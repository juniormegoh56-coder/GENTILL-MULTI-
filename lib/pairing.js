// GENTILL multi-session — Telegram pairing bot.
//
// Same flow as the standalone pairing bot: a user sends a WhatsApp
// number on Telegram, the bot sends back a WhatsApp pairing code,
// the user enters it in WhatsApp. The difference is what happens
// when the link completes:
//
//   OLD (standalone bot): the socket was closed and the temporary
//     auth state DELETED — so even a successful pairing was lost
//     and the bot never ran on that number.
//   NEW (this service): the auth state is SERIALISED and SAVED to
//     the PostgreSQL session store, and the runner starts a live
//     GENTILL socket for that number right away. The number stays
//     connected — any amount of numbers can connect this way.
//
// If the code is not entered within 180s, the temp auth state is
// deleted and the user is told the code expired, as before.
//
// The pairing code, phone number, token and credentials are NEVER
// logged or stored. Only the auth blob goes to the store, encrypted
// when SESSION_ENCRYPTION_KEY is set.
const fs = require('fs');
const os = require('os');
const path = require('path');
const TelegramBot = require('node-telegram-bot-api');
const P = require('pino');
const { HttpsProxyAgent } = require('https-proxy-agent');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');
const store = require('./sessionStore');
// The Paystack gate (lib/payments.js) is optional: it is built locally
// but not shipped to the repo until Junior's Paystack account is approved
// and the live key is set. Requiring it here must never crash the bot
// when the file is absent — the gate simply stays off (fail-open).
let payments = null;
try {
  payments = require('./payments');
} catch (e) {
  console.log('[pair] payments module not present — payment gate off, pairing stays free for now');
}
const setting = require('../bot/setting');

// The owner never pays to connect a number.
const OWNER_NUMBER = (setting.OWNER_NUMBER || '2348030559356').replace(/[^0-9]/g, '');
// The Telegram user allowed to see the connected-numbers list.
// Set as OWNER_TELEGRAM_ID on Render (Junior's Telegram user id).
// Until it is set, /numbers stays open to everyone (same as before)
// and a warning is logged; once set, anyone else gets refused.
const OWNER_TELEGRAM_ID = (process.env.OWNER_TELEGRAM_ID || '').trim();
if (!OWNER_TELEGRAM_ID) {
  console.log('[pair] WARNING: OWNER_TELEGRAM_ID is not set — /numbers is open to everyone on Telegram.');
}

function isTelegramOwner(msg) {
  if (!OWNER_TELEGRAM_ID) return true; // fail-open until the owner id is set
  const ids = [msg && msg.chat && msg.chat.id, msg && msg.from && msg.from.id].map((v) => String(v || ''));
  return ids.includes(OWNER_TELEGRAM_ID);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Describe a Baileys connection.update for the logs without any
// sensitive data: only the connection state and, on disconnect, the reason.
function describeUpdate(u) {
  if (!u) return 'unknown';
  let s = String(u.connection || 'unknown');
  try {
    const disc = u.lastDisconnect;
    if (disc) {
      const err = disc.error;
      const msg = err && err.message ? String(err.message) : (err ? String(err) : '');
      if (msg) s += ` (disconnect: ${msg.slice(0, 200)})`;
      else if (typeof disc.statusCode !== 'undefined') s += ` (disconnect statusCode=${disc.statusCode})`;
    }
  } catch (_) { /* ignore */ }
  return s;
}

// ---------- Disconnect classification ----------
// The pairing code is tied to the auth state (the temp auth dir), NOT to
// one socket instance. So a socket that dies mid-pairing with a
// restartable error can simply be recreated with the same auth dir and
// the code stays valid. Only a logout (or another terminal error) ends
// the pairing. No number, code, token or credential is ever logged here.
const TERMINAL_DISCONNECT_CODES = new Set([401, 403, 411, 440, 500]);

function isLogoutDisconnect(u) {
  const disc = u && u.lastDisconnect;
  if (!disc) return false;
  if (disc.statusCode === 401) return true;
  const err = disc.error;
  const msg = err && err.message ? String(err.message) : '';
  return /logged ?out/i.test(msg);
}

function isRestartableDisconnect(u) {
  const disc = u && u.lastDisconnect;
  const code = disc && disc.statusCode;
  if (typeof code === 'number' && TERMINAL_DISCONNECT_CODES.has(code)) return false;
  if (isLogoutDisconnect(u)) return false;
  return true;
}

function normalizeNumber(text) {
  if (!text) return null;
  const cleaned = String(text).trim().replace(/[\s\-()]/g, '');
  const digits = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  if (!/^\d{10,15}$/.test(digits)) return null;
  return digits;
}

// ---------- Payment gate ----------
// Returns true when the pairing flow may proceed for `number`, false
// when a payment link was just sent and the caller should stop.
// Fail open when PAYSTACK_SECRET_KEY is not set; the owner number
// and numbers that already have a saved session never pay.
// No number, code or credential is ever logged here.
async function checkPaymentGate(bot, number, chatId) {
  if (!payments) return true; // no payments module — gate off, pairing stays free
  if (!payments.paymentsEnabled()) {
    console.log('[pair] PAYSTACK_SECRET_KEY not set — payment gate off, proceeding without payment');
    return true;
  }
  if (number === OWNER_NUMBER) return true;
  try {
    if (await store.getSession(number)) return true; // already connected — no charge
  } catch (e) {
    console.log('[pair] could not check saved sessions, treating as not connected:', e.message);
  }
  if (await payments.isPaid(number)) return true;
  try {
    const { authorization_url, reference } = await payments.initializePayment(number, String(chatId));
    await payments.storePendingPayment(reference, number, String(chatId));
    await bot.sendMessage(chatId, `Connecting this number costs ₦1,000 once. Pay here: ${authorization_url}\n\nAfter payment, send your number again and I'll give you the pairing code.`).catch(() => {});
  } catch (e) {
    console.log('[pair] payment link creation failed:', e && e.message ? e.message : String(e));
    await bot.sendMessage(chatId, 'Sorry, I could not create a payment link right now. Please try again in a minute.').catch(() => {});
  }
  return false;
}

// ---------- Telegram notify ----------
// Lets other parts of the service (e.g. the Paystack webhook) send a
// message through this Telegram bot. No-op until the bot has started.
let telegramBot = null;

function sendTelegramMessage(chatId, text) {
  if (!telegramBot) return Promise.resolve(false);
  return telegramBot.sendMessage(chatId, text).then(() => true).catch(() => false);
}

// Request a pairing code for `number`, keep the socket alive while the
// user enters it, and — when the link completes — SAVE the session to
// the store and start a live GENTILL socket for it via `runner`.
// Returns true if the number was linked and saved, false on timeout.
// `onCode` is called with the code as soon as it is issued.
// Logging: every step is logged; no number, code, token or credential
// is ever logged.
async function requestPairingCode(number, onCode, runner) {
  console.log('[pair] starting pairing flow');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-pair-'));
  let version = null;

  // --- Resilient socket manager ---
  // One holder (`sock`) for the current socket instance. Every socket
  // created here shares the SAME temp auth dir, so the pairing code
  // stays valid across restarts. A single dispatcher feeds every
  // connection.update to the registered watchers, so the waits below
  // survive a socket being recreated underneath them.
  let sock = null;
  let active = false;       // true while the pairing flow is waiting on the socket
  let loggedOut = false;    // true once a logout/terminal disconnect is seen
  let recreating = false;
  let restartCount = 0;
  const watchers = new Set();

  // (Re)create the Baileys socket with the same temp auth dir. The auth
  // state is re-read from disk so credentials saved by creds.update are
  // picked up.
  async function createSocket() {
    const { state, saveCreds } = await useMultiFileAuthState(tmpDir);
    const s = makeWASocket({
      version,
      logger: P({ level: 'silent' }),
      printQRInTerminal: false,
      auth: state,
      browser: ['Ubuntu', 'Chrome', '20.0.04'],
      agent: process.env.HTTPS_PROXY ? new HttpsProxyAgent(process.env.HTTPS_PROXY) : undefined,
    });
    sock = s;
    s.ev.on('connection.update', (u) => {
      console.log('[pair] socket connection.update:', describeUpdate(u));
      if (u.connection === 'close') void handleClose(u);
      for (const w of [...watchers]) { try { w(u); } catch (_) { /* ignore */ } }
    });
    s.ev.on('creds.update', saveCreds);
    return s;
  }

  // A socket just died. Restartable errors (e.g. "Stream Errored
  // (restart required)") -> recreate with the same auth dir and keep
  // waiting; the code stays valid and the 180s clock is NOT reset.
  // Logout / terminal errors -> give up and tell the waiters.
  async function handleClose(u) {
    try {
      if (!active || loggedOut) return;
      if (isLogoutDisconnect(u) || !isRestartableDisconnect(u)) {
        loggedOut = true;
        console.log('[pair] socket closed: logged out or terminal error — giving up, will not recreate');
        for (const w of [...watchers]) { try { w({ connection: 'close', loggedOut: true }); } catch (_) { /* ignore */ } }
        return;
      }
      if (recreating) return;
      recreating = true;
      try {
        restartCount += 1;
        console.log(`[pair] socket closed with a restartable error (restart #${restartCount}) — recreating with the same auth dir, code stays valid`);
        try { sock.end(); } catch (_) { /* ignore */ }
        await sleep(2000);
        if (!active || loggedOut) return;
        await createSocket();
        console.log('[pair] socket recreated — still waiting for the link');
      } catch (e) {
        console.log('[pair] socket recreation failed:', e && e.message ? e.message : String(e));
      } finally {
        recreating = false;
      }
    } catch (e) {
      console.log('[pair] error handling socket close:', e && e.message ? e.message : String(e));
    }
  }

  // Wait until the socket reaches 'connecting' or 'open', up to
  // `timeoutMs`. Survives socket recreations. Resolves true if it got
  // there, false on timeout or logout.
  function waitForSocketReady(timeoutMs) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { cleanup(); resolve(false); }, timeoutMs);
      const watcher = (u) => {
        if (u.loggedOut) { cleanup(); resolve(false); return; }
        if (u && (u.connection === 'connecting' || u.connection === 'open')) { cleanup(); resolve(true); }
      };
      const cleanup = () => { clearTimeout(timer); watchers.delete(watcher); };
      watchers.add(watcher);
    });
  }

  // Wait until the link completes ('open') or `timeoutMs` passes.
  // Resolves { linked: true } on open, { linked: false } on timeout.
  // Throws on logout/terminal disconnect. The window is absolute —
  // socket restarts do NOT reset the clock.
  function waitForLink(timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        console.log('[pair] waitForLink timed out — link not completed within the wait');
        cleanup();
        resolve({ linked: false });
      }, timeoutMs);
      const watcher = (u) => {
        if (u.loggedOut) { cleanup(); reject(new Error('logged out during pairing')); return; }
        if (u.connection === 'open') {
          console.log('[pair] waitForLink: connection opened — number linked');
          cleanup();
          resolve({ linked: true });
        }
      };
      const cleanup = () => { clearTimeout(timer); watchers.delete(watcher); };
      watchers.add(watcher);
    });
  }

  try {
    const v = await fetchLatestBaileysVersion();
    version = v.version;
    console.log('[pair] fetched latest Baileys version:', version.join('.'));
    await createSocket();
    active = true;
    console.log('[pair] Baileys socket created, temp auth dir ready');

    // Do not ask for a code until the socket has actually connected to
    // WhatsApp ('connecting' or 'open'). A code requested before the
    // socket is live is refused by WhatsApp ("Couldn't link device").
    console.log('[pair] waiting up to 20s for the socket to connect to WhatsApp');
    const ready = await waitForSocketReady(20000);
    if (!ready) {
      console.log('[pair] socket never reached connecting/open within 20s — aborting pairing');
      throw new Error('socket did not connect to WhatsApp in time');
    }
    console.log('[pair] socket connected to WhatsApp — requesting pairing code');

    // Request the code (retry a few times, 3s apart). Uses the current
    // socket from the holder, so a recreated socket is picked up.
    let code = null;
    let lastErr = null;
    for (let attempt = 1; attempt <= 6; attempt++) {
      await sleep(3000);
      console.log(`[pair] requesting pairing code, attempt ${attempt}/6`);
      try {
        code = await sock.requestPairingCode(number);
        if (code) {
          console.log(`[pair] pairing code issued on attempt ${attempt}`);
          break;
        }
        console.log(`[pair] pairing code request returned empty on attempt ${attempt}`);
      } catch (e) {
        lastErr = e;
        console.log(`[pair] pairing code request failed on attempt ${attempt}:`, e && e.message ? e.message : String(e));
      }
    }
    if (!code) {
      console.log('[pair] all pairing code attempts failed');
      throw new Error(lastErr ? lastErr.message : 'could not get a pairing code');
    }

    // Send the code to the user immediately, then wait for them to enter it.
    if (onCode) await onCode(code);
    console.log('[pair] code sent to user — waiting up to 180s for the link to complete');

    const { linked } = await waitForLink(180000);
    console.log('[pair] wait finished — linked:', linked);
    if (!linked) return false;

    // LINKED — save the session instead of deleting it. The auth files
    // in tmpDir are now the live credentials for this number.
    const blob = store.serializeAuthDir(tmpDir);
    await store.saveSession(number, blob);
    console.log('[pair] session saved to the store — starting a live GENTILL socket for it');
    try {
      await runner.startSession(number);
    } catch (e) {
      console.log('[pair] live socket start failed after save (the 2-minute poller will retry):', e.message);
    }
    return true;
  } finally {
    active = false;
    console.log('[pair] cleaning up pairing socket and temp auth dir');
    try { if (sock) sock.end(); } catch (_) { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
}

// Start the Telegram bot. `runner` is the session runner (for starting
// a live socket right after a pairing, and for /numbers).
function startPairingBot(runner) {
  const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const bot = new TelegramBot(TOKEN, { polling: true });
  telegramBot = bot;

  const feeLine = payments && payments.paymentsEnabled()
    ? '\n\n💰 Connecting a number costs ₦1,000 once — you pay here on Telegram before I send the pairing code.'
    : '';
  const WELCOME = `👋 Welcome to the GENTILL pairing bot.\n\nSend me a WhatsApp phone number (country code, no +, e.g. 2348030559356) and I will send back a WhatsApp pairing code.\n\nThen open WhatsApp on that phone, go to Linked Devices > Link a device > Link with phone number, and enter the code.\n\nOnce linked, that number stays connected to GENTILL — any amount of numbers can connect, one after another. Send /numbers to see which numbers are connected.${feeLine}`;

  bot.onText(/\/start/, (msg) => {
    bot.sendMessage(msg.chat.id, WELCOME).catch(() => {});
  });

  bot.onText(/\/numbers/, (msg) => {
    // Only the owner may see who is connected to the bot (Junior's rule).
    if (!isTelegramOwner(msg)) {
      bot.sendMessage(msg.chat.id, '🔒 Only the owner can see the numbers connected to GENTILL.').catch(() => {});
      return;
    }
    const list = runner.status();
    const text = list.length
      ? `📱 Numbers connected to GENTILL (${list.length}):\n\n` + list.map((s) => `• ${s.number} — ${s.state}`).join('\n')
      : '📱 No numbers are connected to GENTILL yet. Send a WhatsApp number to connect one.';
    bot.sendMessage(msg.chat.id, text).catch(() => {});
  });

  bot.on('message', async (msg) => {
    const chatId = msg.chat.id;
    const text = (msg.text || '').trim();
    if (!text) return;
    if (text.startsWith('/')) return; // commands handled above; ignore others

    const number = normalizeNumber(text);
    if (!number) {
      console.log('[pair] Telegram message received with an invalid number — asking for a valid number');
      await bot.sendMessage(chatId, 'Please send a valid WhatsApp number — country code, no +, digits only (10–15 digits), e.g. 2348030559356.').catch(() => {});
      return;
    }

    console.log('[pair] Telegram message received with a valid number — checking payment gate');
    if (!(await checkPaymentGate(bot, number, chatId))) return;
    console.log('[pair] payment gate passed — starting pairing flow');
    await bot.sendMessage(chatId, `Requesting a pairing code for ${number}…`).catch(() => {});
    try {
      const linked = await requestPairingCode(number, async (code) => {
        await bot.sendMessage(chatId, `Your WhatsApp pairing code is: ${code}\n\nOpen WhatsApp on ${number}, go to Linked Devices > Link a device > Link with phone number, and enter the code within a few minutes.`).catch(() => {});
      }, runner);
      if (linked) {
        console.log('[pair] pairing flow finished — number linked and saved');
        await bot.sendMessage(chatId, `✅ ${number} is now connected to GENTILL and will stay connected. Send /numbers to see all connected numbers.\n\n📢 Follow our channel: https://whatsapp.com/channel/0029Vb7m8hF3GJOrQUFhjj2M`).catch(() => {});
      } else {
        console.log('[pair] pairing flow finished — code expired (not entered in time)');
        await bot.sendMessage(chatId, `The pairing code for ${number} expired — it was not entered in time. Send the number again and I will give you a new code.`).catch(() => {});
      }
    } catch (e) {
      console.log('[pair] pairing flow failed:', e && e.message ? e.message : String(e));
      await bot.sendMessage(chatId, 'Sorry, I could not get a pairing code for that number right now. Please check the number and try again in a minute.').catch(() => {});
    }
  });

  bot.on('polling_error', (err) => {
    console.log('Telegram polling error:', err && err.message ? err.message : err);
  });

  console.log('Telegram pairing bot started.');
  return bot;
}

module.exports = { startPairingBot, requestPairingCode, isLogoutDisconnect, isRestartableDisconnect, sendTelegramMessage, checkPaymentGate };
