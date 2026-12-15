// ============================================================
// GENTILL multi-session — per-number bot engine.
//
// This is the live GENTILL bot's index.js refactored so the SAME
// behaviour runs once per connected WhatsApp number, each with its
// own Baileys socket and its own auth dir:
//
//   startSession(number, authDir, hooks) -> session handle
//
//   hooks.onCredsChanged(number, authDir) — auth files changed:
//     the runner re-serialises the dir and saves it to the store.
//   hooks.onLoggedOut(number) — WhatsApp logged this number out
//     (session invalid): the runner deletes it from the store.
//
// Per-session state (mode, paused chats, sent-message ids, timers)
// lives inside the session closure, so sessions never interfere
// with each other. Plugins and lib modules are loaded once and
// shared: they are stateless per message, except groupToggles and
// the AI chat history, which are keyed by group/chat JID — and a
// JID belongs to exactly one WhatsApp account, so sharing is safe.
// ============================================================
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} = require('@whiskeysockets/baileys');
const fs = require('fs');
const path = require('path');
const P = require('pino');
const config = require('./setting');
const { getNumberMode, setNumberMode } = require('../lib/sessionStore');
const { handleViewOnce } = require('./lib/viewOnceHandler');
const { aiChatReply } = require('./lib/aiChat');
const { shouldReplyInGroup } = require('./lib/groupAi');
const groupToggles = require('./lib/groupToggles');
const antiprotect = require('./plugins/antiprotect');
const downloadPlugins = require('./plugins/download');

const PREFIX = config.PREFIX || '.';
const BOT_NAME = config.BOT_NAME || 'GENTILL';
const OWNER_NUMBER = (config.OWNER_NUMBER || '2348030559356').replace(/[^0-9]/g, '');
const OWNER_NAME = config.OWNER_NAME || '☠️BEOWULF☠️';
const OWNER_LID = (config.OWNER_LID || '240561856467188').replace(/[^0-9]/g, '');
const ownerJid = OWNER_NUMBER + '@s.whatsapp.net';

// Only these numbers may reply to inbox (DM) messages. Junior's rule:
// 2348082538687 is the AI bot number — even if the bot is connected to
// multiple numbers, ONLY this number has the right to reply to inbox
// messages. Every other number stays silent in DMs (owner commands
// still work everywhere — that is how Junior controls the bot).
const INBOX_AI_ONLY = new Set(
  String(config.INBOX_AI_ONLY || '')
    .split(',')
    .map((s) => s.replace(/[^0-9]/g, ''))
    .filter(Boolean)
);
function isInboxAiOn(num) {
  return INBOX_AI_ONLY.has(String(num || '').replace(/[^0-9]/g, ''));
}

// Where auto-download may run: groups, the inboxes of the numbers in
// INBOX_AI_ONLY, and the owner's self-chat (a DM with himself). Other
// people's DMs to a number without inbox rights stay silent.
function isAutodlAllowed(remoteJid, isGroup, num) {
  return !!isGroup || isInboxAiOn(num) || String(remoteJid || '') === ownerJid;
}

// Is this session's bot an admin of this group? Junior's rule: the bot
// must be an admin before it can work in a group at all. Returns false
// when the bot's own JID is unknown or the metadata cannot be read,
// so a group the bot cannot verify stays silent.
async function isBotGroupAdmin(sock, groupJid) {
  const botJid = sock && sock.user && sock.user.id;
  if (!botJid) return false;
  return antiprotect.isGroupAdmin(sock, groupJid, botJid);
}

// ---------------- Plugin loader (once, shared by all sessions) ----------------
const plugins = [];
const PLUGIN_DIR = path.join(__dirname, 'plugins');
if (fs.existsSync(PLUGIN_DIR)) {
  for (const file of fs.readdirSync(PLUGIN_DIR).filter((f) => f.endsWith('.js'))) {
    try {
      const loaded = require(path.join(PLUGIN_DIR, file));
      const list = Array.isArray(loaded) ? loaded : [loaded];
      for (const plugin of list) {
        if (plugin && plugin.command) {
          plugins.push(plugin);
          console.log(`🔌 Loaded plugin: ${file} (${[].concat(plugin.command).join(', ')})`);
        }
      }
    } catch (e) {
      console.log(`⚠️ Failed to load plugin ${file}: ${e.message}`);
    }
  }
}
console.log(`✅ Plugins loaded: ${plugins.length}`);

// ---------------- Helpers ----------------
function getBody(msg) {
  const m = msg.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ''
  ).trim();
}

function participantId(p) {
  return typeof p === 'string' ? p : p?.id || '';
}

function isOwnerJid(jid) {
  if (!jid) return false;
  // Compare by number, ignoring the domain and any :device suffix, so
  // the owner's phone number, device-suffixed JIDs and his LID
  // (240561856467188@lid, how his messages arrive in groups) all match.
  const num = String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
  return num === OWNER_NUMBER || num === OWNER_LID;
}

// Is this message from the person who linked THIS number? Their
// number matches the session's number, or the message was sent by
// the session itself (fromMe — e.g. they message their own bot).
// Junior's rule: that person can switch their own number between
// public and private, and can use commands on it even in private
// mode. A stranger's LID never matches: only the number itself
// counts, plus fromMe, which WhatsApp sets for the account's own
// messages.
function isSessionOwnerFor(sessionNumber, senderJid, fromMe) {
  if (fromMe) return true;
  if (!senderJid) return false;
  const num = String(senderJid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
  return num === String(sessionNumber || '').replace(/[^0-9]/g, '');
}

// Who may run a command on a number: in public mode everyone; in
// private mode only Junior (the bot's owner) and the person who
// linked that number. Everyone else is ignored, as before.
function isCommandAllowed(mode, isOwner, isSessionOwner) {
  return String(mode || '').toLowerCase() !== 'private' || !!isOwner || !!isSessionOwner;
}

// ---------------- One session ----------------
// `number` is the WhatsApp number this session is linked to (digits only).
// `authDir` holds that number's Baileys auth files (restored from the
// store by the runner). Returns a handle { number, state, stop() }.
async function startSession(number, authDir, hooks = {}) {
  const log = (...args) => console.log(`[${number}]`, ...args);

  // Per-session state.
  let currentMode = (config.MODE || 'public').toLowerCase();
  const pausedChats = new Set();
  const sentMsgIds = new Set();

  // Each number keeps its own mode, saved in the store. Load it now;
  // if this number has none saved (or the store cannot be read),
  // stay on the default above.
  try {
    const savedMode = await getNumberMode(number);
    if (savedMode) currentMode = savedMode;
  } catch (e) {
    log('⚠️ Could not load saved mode, using default:', e.message);
  }

  let sock = null;
  let onlineTimer = null;
  let reconnectTimer = null;
  let persistTimer = null;
  let stopped = false;
  let state = 'starting'; // starting | connected | reconnecting | logged-out | stopped

  function setMode(mode) {
    currentMode = mode;
    log(`⚙️ Mode set to: ${currentMode}`);
    // Save this number's mode so it survives a restart. Fire-and-
    // forget: the mode already works in memory, and if the store
    // cannot be reached the failure is logged, not thrown.
    try {
      const p = setNumberMode(number, mode);
      if (p && typeof p.catch === 'function') {
        p.catch((e) => log('⚠️ Could not save mode:', e.message));
      }
    } catch (e) {
      log('⚠️ Could not save mode:', e.message);
    }
  }
  function isChatPaused(jid) { return pausedChats.has(jid); }
  function setChatPaused(jid, paused) {
    if (paused) pausedChats.add(jid); else pausedChats.delete(jid);
    log(`⏸️ Chat ${paused ? 'paused' : 'resumed'}: ${jid}`);
  }

  async function persist() {
    // Auth files changed (or the periodic sweep fired): push the whole
    // auth dir back to the store. Never logs any credential content.
    try {
      if (hooks.onCredsChanged) await hooks.onCredsChanged(number, authDir);
    } catch (e) {
      log('⚠️ Failed to persist session:', e.message);
    }
  }

  async function connect() {
    if (stopped) return;
    const { version } = await fetchLatestBaileysVersion();
    const { state: authState, saveCreds } = await useMultiFileAuthState(authDir);

    sock = makeWASocket({
      version,
      auth: authState,
      printQRInTerminal: false,
      browser: Browsers.ubuntu('Chrome'),
      logger: P({ level: 'silent' }),
    });

    sock.ev.on('creds.update', async () => {
      try { await saveCreds(); } catch (_) { /* ignore */ }
      await persist();
    });

    // Track messages the bot itself sends, so their echoes back from
    // WhatsApp are not answered (that would loop forever).
    const rawSend = sock.sendMessage.bind(sock);
    sock.sendMessage = async (...args) => {
      const sent = await rawSend(...args);
      if (sent && sent.key && sent.key.id) {
        sentMsgIds.add(sent.key.id);
        setTimeout(() => sentMsgIds.delete(sent.key.id), 10 * 60 * 1000);
      }
      return sent;
    };

    // Always online: set presence to available and refresh it.
    const stayOnline = async () => {
      try { await sock.sendPresenceUpdate('available'); } catch (e) { /* socket not ready yet */ }
    };
    onlineTimer = setInterval(stayOnline, 60 * 1000);

    // Periodic persist: signal key files rotate without a creds.update,
    // so re-save the auth dir every minute while connected.
    persistTimer = setInterval(() => { persist(); }, 60 * 1000);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect } = update;
      if (connection === 'open') {
        state = 'connected';
        log('✅ Bot connected to WhatsApp!');
        await stayOnline();
        // Tell the connected number itself it is live — never the owner
        // number (Junior, 2026-12-15: CONNECTED messages were spamming 803;
        // it should show in the number that connected).
        try {
          await sock.sendMessage(number + '@s.whatsapp.net', {
            text: `✅ *${BOT_NAME} CONNECTED SUCCESSFULLY*\n\n🤖 Bot is online and ready on ${number}.\n📩 Send ${PREFIX}menu to see commands.\n\n📢 Follow our channel: https://whatsapp.com/channel/0029Vb7m8hF3GJOrQUFhjj2M`,
          });
        } catch (e) {
          log('⚠️ Could not send connection message:', e.message);
        }
      }
      if (connection === 'close') {
        clearInterval(onlineTimer);
        clearInterval(persistTimer);
        const code = lastDisconnect?.error?.output?.statusCode;
        log(`🔌 Connection closed (code ${code}).`);
        if (stopped) return;
        if (code === DisconnectReason.loggedOut || code === 401) {
          state = 'logged-out';
          log('❌ Logged out / session invalid for this number.');
          await persist();
          if (hooks.onLoggedOut) {
            try { await hooks.onLoggedOut(number); } catch (e) { log('⚠️ onLoggedOut hook failed:', e.message); }
          }
          return;
        }
        state = 'reconnecting';
        log('Reconnecting in 5s...');
        if (!reconnectTimer) {
          reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, 5000);
        }
      }
    });

    // ---- Incoming messages: groups AND private inbox ----
    sock.ev.on('messages.upsert', async ({ messages }) => {
      const msg = messages[0];
      if (!msg || !msg.message) return;
      const remoteJid = msg.key.remoteJid;
      const isGroup = remoteJid.endsWith('@g.us');
      const sender = msg.key.participant || msg.key.remoteJid;
      const body = getBody(msg);

      // The bot's own sent message echoing back — never answer it.
      if (msg.key && msg.key.id && sentMsgIds.has(msg.key.id)) return;

      log(`📩 Incoming: fromMe=${!!msg.key.fromMe} chat=${isGroup ? 'group' : 'inbox'} sender=${sender} body="${body.slice(0, 80)}"`);

      try { await stayOnline(); } catch (e) { /* ignore */ }

      // Owner check (commands are owner-only in private mode).
      const isOwner = isOwnerJid(sender) || !!msg.key.fromMe;

      // Session-owner check: the person who linked THIS number can
      // use commands on it even in private mode, and can switch its
      // mode with .mode. Junior (isOwner) can do that on every number.
      const isSessionOwner = isSessionOwnerFor(number, sender, !!msg.key.fromMe);

      // Junior's rule: the bot must be an admin of a group before it
      // can work there at all — no AI replies, no menu, no commands,
      // no auto-download, no view-once replies, no anti-link work.
      // If it is not an admin of this group, the message is ignored
      // completely. DMs are unaffected — the bot always works in inbox.
      if (isGroup && !(await isBotGroupAdmin(sock, remoteJid))) return;

      // View Once messages: detect and ask the sender to resend normally.
      // The bot never opens or saves view-once media. A paused chat gets
      // no reply at all — paused means the bot goes quiet. And only the
      // numbers in INBOX_AI_ONLY may reply in a DM; other numbers stay
      // silent there (in groups the reply is a group message, so it stays).
      if (!isChatPaused(remoteJid) && (isGroup || isInboxAiOn(number))) {
        try { await handleViewOnce(sock, msg); } catch (e) { /* ignore */ }
      }

      // Mark message as read — OFF by default (READ_MESSAGE is 'false').
      // Junior's rule: the bot must not open his messages, so a message
      // stays unread until he opens it himself and he keeps getting
      // its notification. This block only runs if READ_MESSAGE is
      // turned on in the environment.
      if (config.READ_MESSAGE === 'true' || config.READ_MESSAGE === true) {
        try { await sock.readMessages([msg.key]); } catch (e) { /* ignore */ }
      }

      if (!body) return;

      // Group protection: delete links / status shares from non-admins.
      // Only in groups where .antilink / .antistatus is ON. Never deletes
      // the owner's, admins' or the bot's own messages, and never deletes
      // bot commands. If a message was deleted, stop processing it.
      try {
        if (await antiprotect.checkAntiprotect(sock, msg, { body, isGroup, sender, isOwner, prefix: PREFIX })) return;
      } catch (e) { log('⚠️ Antiprotect check failed:', e.message); }

      // Auto-download: paste a media link and the bot downloads it.
      // Only for plain messages (never commands, never in a paused
      // chat). It runs in groups, in the inboxes of the numbers in
      // INBOX_AI_ONLY, and in the owner's self-chat (remoteJid ===
      // ownerJid) — so Junior can paste a link to himself and get the
      // download. The owner's own messages count too: the bot's own
      // sent messages are already filtered out at the top of the
      // handler (sentMsgIds), so this cannot loop on the bot's own
      // replies. Runs after the anti-link check, so a supported media
      // link in a group with anti-link ON is downloaded, not deleted.
      // If the link was handled, stop processing the message.
      if (!body.startsWith(PREFIX) && !isChatPaused(remoteJid) && isAutodlAllowed(remoteJid, isGroup, number)) {
        try {
          const url = downloadPlugins.extractFirstUrl(body);
          if (url && await downloadPlugins.handleAutoDownload(sock, msg, url, { isGroup, sender, isOwner, prefix: PREFIX })) return;
        } catch (e) { log('⚠️ Auto-download failed:', e.message); }
      }

      // Plain "pause" / "resume" with no dot, from the owner, works like
      // the command — Junior tried saying "pause" in a chat and the bot
      // ignored it, because only ".pause" was a command. Exact word only,
      // so normal chat ("let's pause the game") is untouched, and only
      // the owner can trigger it.
      const plainWord = body.toLowerCase();
      if ((plainWord === 'pause' || plainWord === 'resume') && isOwner) {
        const wordPlugin = plugins.find((p) => [].concat(p.command).map((c) => c.toLowerCase()).includes(plainWord));
        if (wordPlugin) {
          try {
            await wordPlugin.run(sock, msg, [], { prefix: PREFIX, botName: BOT_NAME, isGroup, sender, ownerJid, ownerName: OWNER_NAME, ownerNumber: OWNER_NUMBER, isOwner, isSessionOwner, mode: currentMode, setMode, isChatPaused, setChatPaused });
          } catch (e) {
            log(`❌ Plain-word ${plainWord} failed:`, e.message);
          }
          return;
        }
      }

      // Commands: in public mode everyone can use them. In private
      // mode only Junior and the person who linked this number can
      // — everyone else is ignored, as before.
      // (Group admin is already enforced by the central gate above:
      // in a group where the bot is not an admin, no message here
      // is ever processed, so .menu needs no separate check.)
      if (body.startsWith(PREFIX)) {
        if (!isCommandAllowed(currentMode, isOwner, isSessionOwner)) return;
        const [cmdName, ...args] = body.slice(PREFIX.length).trim().split(/\s+/);
        const command = (cmdName || '').toLowerCase();
        log(`🔍 Command: ${command} from ${sender} (${isGroup ? 'group' : 'inbox'})`);
        const plugin = plugins.find((p) => [].concat(p.command).map((c) => c.toLowerCase()).includes(command));
        if (plugin) {
          if (config.AUTO_TYPING === 'true' || config.AUTO_TYPING === true) {
            try { await sock.sendPresenceUpdate('composing', remoteJid); } catch (e) { /* ignore */ }
          }
          try {
            await plugin.run(sock, msg, args, { prefix: PREFIX, botName: BOT_NAME, isGroup, sender, ownerJid, ownerName: OWNER_NAME, ownerNumber: OWNER_NUMBER, isOwner, isSessionOwner, mode: currentMode, setMode, isChatPaused, setChatPaused });
          } catch (e) {
            log(`❌ Command ${command} failed:`, e.message);
            try { await sock.sendMessage(remoteJid, { text: '❌ Something went wrong running that command.' }, { quoted: msg }); } catch (_) { /* ignore */ }
          }
          try { await sock.sendPresenceUpdate('paused', remoteJid); } catch (e) { /* ignore */ }
        }
        return;
      }

      // Human-like chat in the inbox: AI only.
      // Commands stay limited in private mode (Junior and the
      // number's owner only), but chatting works for anyone who
      // messages the inbox. The pattern fallback was removed
      // on Junior's request: the bot answers with Gemini AI only. If
      // the AI fails, it stays silent (the failure is logged) instead
      // of sending a generic line. A paused chat gets no AI replies at
      // all — the owner paused it with .pause to talk himself.
      // ONLY the numbers in INBOX_AI_ONLY may reply here (Junior's rule:
      // 2348082538687 is the AI number — even with several numbers
      // connected, only it has the right to reply to inbox messages).
      // Other numbers stay silent in DMs: no AI chat, no relay.
      if (!isGroup && remoteJid !== 'status@broadcast' && (config.AUTO_REPLY === 'true' || config.AUTO_REPLY === true)) {
        if (isChatPaused(remoteJid)) return;
        if (!isInboxAiOn(number)) return;

        // Relay: "tell ☠️BEOWULF☠️ ..." -> forward it to the owner.
        // Anyone chatting with the bot can ask it to pass a message to
        // ☠️BEOWULF☠️. The bot sends it to the owner's number and confirms
        // to the sender.
        // Strip emoji/symbols so "tell ☠️BEOWULF☠️ ..." matches like "tell Beowulf ...".
        const relayBody = body.replace(/[^\p{L}\p{N}\s.,!?':;\-]/gu, '').replace(/\s+/g, ' ').trim();
        const relayMatch = relayBody.match(/^(?:tell|message|pass(?: a message)? to)\s+(?:junior|my owner|the owner|beowulf)\b\s*[:,\-]?\s*(.+)$/i);
        if (relayMatch) {
          let relayText = (relayMatch[1] || '').trim().replace(/^that\s+/i, '');
          if (relayText) {
            const from = String(sender || remoteJid).replace(/@.*$/, '');
            try {
              await sock.sendMessage(ownerJid, {
                text: `💬 *Message for you from ${from}:*\n\n${relayText}\n\n— sent via ${BOT_NAME} (${number})`,
              });
              await sock.sendMessage(remoteJid, {
                text: `✅ Done — I told ☠️BEOWULF☠️: "${relayText}"`,
              }, { quoted: msg });
            } catch (e) {
              log('⚠️ Relay failed:', e.message);
            }
            return;
          }
        }

        // Only numbers in INBOX_AI_ONLY reach this line — the gate
        // above already returned for every other number.
        const reply = await aiChatReply(body, remoteJid);
        if (reply) {
          try {
            await sock.sendPresenceUpdate('composing', remoteJid);
            await new Promise((r) => setTimeout(r, 800 + Math.random() * 1200));
            await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
            await sock.sendPresenceUpdate('paused', remoteJid);
          } catch (e) { /* ignore */ }
        }
        return;
      }

      // Group chat: the AI joins in like a normal human when someone talks
      // TO it — tags it or calls it by name (GENTILL / Beowulf). Nothing
      // else triggers it: not a plain "hi", not a reply to its message.
      // It never answers every message: that would spam the group.
      // Per-group toggle: .groupai on|off (group admins / owner).
      // A paused chat gets no AI replies at all.
      // The AI sees who is talking (pushName) so it can answer by name.
      // (Groups where the bot is not an admin never reach this block —
      // the central gate at the top of the handler returns first.)
      if (isGroup && (config.AUTO_REPLY === 'true' || config.AUTO_REPLY === true)) {
        if (isChatPaused(remoteJid)) return;
        if (groupToggles.isGroupAiOn(remoteJid) && shouldReplyInGroup(msg, number, body)) {
          const who = msg.pushName || String(sender).split('@')[0].replace(/[^0-9]/g, '') || 'someone';
          const reply = await aiChatReply(`${who}: ${body}`, remoteJid);
          if (reply) {
            try {
              await sock.sendPresenceUpdate('composing', remoteJid);
              await new Promise((r) => setTimeout(r, 800 + Math.random() * 1200));
              await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
              await sock.sendPresenceUpdate('paused', remoteJid);
            } catch (e) { /* ignore */ }
          }
          return;
        }
        // Junior's rule: in a group the bot only answers when someone
        // calls its name (tag / reply / name) — a plain "hi" gets no
        // reply, and his own messages only ever run commands (.menu).
        // So there is deliberately no greeting auto-reply here.
      }
    });

    // Welcome / Goodbye in groups. Only in groups where the bot is an
    // admin (Junior's rule) — otherwise it stays silent there.
    sock.ev.on('group-participants.update', async (update) => {
      try {
        const groupJid = update.id;
        if (!(await isBotGroupAdmin(sock, groupJid))) return;
        const metadata = await sock.groupMetadata(groupJid).catch(() => null);
        const groupName = metadata?.subject || 'this group';
        const count = metadata?.participants?.length || '';
        for (const raw of update.participants || []) {
          const user = participantId(raw);
          if (!user) continue;
          const mention = user.split('@')[0];
          if (update.action === 'add' && groupToggles.isWelcomeOn(groupJid, config.SEND_WELCOME === 'true' || config.SEND_WELCOME === true)) {
            await sock.sendMessage(groupJid, {
              text: `👋 Welcome @${mention} to *${groupName}*!\nMembers: ${count}\n\nSend *${PREFIX}menu* to see what ${BOT_NAME} can do.`,
              mentions: [user],
            });
          }
          if (update.action === 'remove' && groupToggles.isGoodbyeOn(groupJid, config.GOODBYE === 'true' || config.GOODBYE === true)) {
            await sock.sendMessage(groupJid, {
              text: `👋 @${mention} left *${groupName}*.\nWe'll miss you!`,
              mentions: [user],
            });
          }
        }
      } catch (e) {
        log('⚠️ Welcome/Goodbye error:', e.message);
      }
    });
  }

  await connect();

  return {
    number,
    get state() { return state; },
    async stop() {
      stopped = true;
      state = 'stopped';
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (onlineTimer) clearInterval(onlineTimer);
      if (persistTimer) clearInterval(persistTimer);
      try { if (sock) sock.end(); } catch (_) { /* ignore */ }
      log('🛑 Session stopped.');
    },
  };
}

module.exports = { startSession, plugins, config, isOwnerJid, isInboxAiOn, isAutodlAllowed, isBotGroupAdmin, isSessionOwnerFor, isCommandAllowed };
