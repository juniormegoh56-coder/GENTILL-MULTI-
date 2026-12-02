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

// Wait until the Baileys socket reaches 'connecting' or 'open' (it has
// actually connected to WhatsApp), up to `timeoutMs`. Resolves true if
// it got there, false on timeout.
function waitForSocketReady(sock, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(false);
    }, timeoutMs);
    const onUpdate = (u) => {
      if (u && (u.connection === 'connecting' || u.connection === 'open')) {
        cleanup();
        resolve(true);
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      try { sock.ev.off('connection.update', onUpdate); } catch (_) { /* ignore */ }
    };
    sock.ev.on('connection.update', onUpdate);
  });
}

// Wait until the socket reports connection 'open' (the user entered
// the pairing code in WhatsApp and the link completed), or until
// `timeoutMs` passes. Resolves true on open, false on timeout.
function waitForLink(sock, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      console.log('[pair] waitForLink timed out — link not completed within the wait');
      cleanup();
      resolve(false);
    }, timeoutMs);
    const onUpdate = ({ connection }) => {
      if (connection === 'open') {
        console.log('[pair] waitForLink: connection opened — number linked');
        cleanup();
        resolve(true);
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      try { sock.ev.off('connection.update', onUpdate); } catch (_) { /* ignore */ }
    };
    sock.ev.on('connection.update', onUpdate);
  });
}

function normalizeNumber(text) {
  if (!text) return null;
  const cleaned = String(text).trim().replace(/[\s\-()]/g, '');
  const digits = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  if (!/^\d{10,15}$/.test(digits)) return null;
  return digits;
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
  let sock = null;
  let onConnUpdate = null;
  try {
    const { version } = await fetchLatestBaileysVersion();
    console.log('[pair] fetched latest Baileys version:', version.join('.'));
    const { state, saveCreds } = await useMultiFileAuthState(tmpDir);
    sock = makeWASocket({
      version,
      logger: P({ level: 'silent' }),
      printQRInTerminal: false,
      auth: state,
      browser: ['Ubuntu', 'Chrome', '20.0.04'],
      agent: process.env.HTTPS_PROXY ? new HttpsProxyAgent(process.env.HTTPS_PROXY) : undefined,
    });
    console.log('[pair] Baileys socket created, temp auth dir ready');
    onConnUpdate = (u) => {
      console.log('[pair] socket connection.update:', describeUpdate(u));
    };
    sock.ev.on('connection.update', onConnUpdate);
    sock.ev.on('creds.update', saveCreds);

    // Do not ask for a code until the socket has actually connected to
    // WhatsApp ('connecting' or 'open'). A code requested before the
    // socket is live is refused by WhatsApp ("Couldn't link device").
    console.log('[pair] waiting up to 20s for the socket to connect to WhatsApp');
    const ready = await waitForSocketReady(sock, 20000);
    if (!ready) {
      console.log('[pair] socket never reached connecting/open within 20s — aborting pairing');
      throw new Error('socket did not connect to WhatsApp in time');
    }
    console.log('[pair] socket connected to WhatsApp — requesting pairing code');

    // Request the code (retry a few times, 3s apart).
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

    const linked = await waitForLink(sock, 180000);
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
    console.log('[pair] cleaning up pairing socket and temp auth dir');
    try { if (sock && onConnUpdate) sock.ev.off('connection.update', onConnUpdate); } catch (_) { /* ignore */ }
    try { if (sock) sock.end(); } catch (_) { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
}

// Start the Telegram bot. `runner` is the session runner (for starting
// a live socket right after a pairing, and for /numbers).
function startPairingBot(runner) {
  const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const bot = new TelegramBot(TOKEN, { polling: true });

  const WELCOME = `👋 Welcome to the GENTILL pairing bot.\n\nSend me a WhatsApp phone number (country code, no +, e.g. 2348030559356) and I will send back a WhatsApp pairing code.\n\nThen open WhatsApp on that phone, go to Linked Devices > Link a device > Link with phone number, and enter the code.\n\nOnce linked, that number stays connected to GENTILL — any amount of numbers can connect, one after another. Send /numbers to see which numbers are connected.`;

  bot.onText(/\/start/, (msg) => {
    bot.sendMessage(msg.chat.id, WELCOME).catch(() => {});
  });

  bot.onText(/\/numbers/, (msg) => {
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

    console.log('[pair] Telegram message received with a valid number — starting pairing flow');
    await bot.sendMessage(chatId, `Requesting a pairing code for ${number}…`).catch(() => {});
    try {
      const linked = await requestPairingCode(number, async (code) => {
        await bot.sendMessage(chatId, `Your WhatsApp pairing code is: ${code}\n\nOpen WhatsApp on ${number}, go to Linked Devices > Link a device > Link with phone number, and enter the code within a few minutes.`).catch(() => {});
      }, runner);
      if (linked) {
        console.log('[pair] pairing flow finished — number linked and saved');
        await bot.sendMessage(chatId, `✅ ${number} is now connected to GENTILL and will stay connected. Send /numbers to see all connected numbers.`).catch(() => {});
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

module.exports = { startPairingBot };
