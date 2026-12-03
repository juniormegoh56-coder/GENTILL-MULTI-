// Group protection: .antilink and .antistatus (group admins / owner only).
// When ON, the bot deletes offending messages from non-admins.
// Toggles live in memory (lib/groupToggles.js) and reset on restart.
// This module also exports checkAntiprotect(), which the main message
// handler in index.js calls, and isGroupAdmin(), shared with welcome.js.
const groupToggles = require('../lib/groupToggles');
const { extractFirstUrl, isActionableMediaUrl } = require('../lib/mediaLinks');

const LINK_RE = /(https?:\/\/[^\s]+|www\.[^\s]+|\b(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|buff\.ly|rebrand\.ly|cutt\.ly|shorte\.st|adf\.ly|wa\.me|chat\.whatsapp\.com)\/[^\s]*)/i;
const STATUS_LINK_RE = /(status\.whatsapp\.com|whatsapp\.com\/status|wa\.me\/status)/i;

function digitsOf(j) {
  return String(j || '').split('@')[0].split(':')[0];
}

// The actual content of a message, unwrapping ephemeral / view-once
// wrappers Baileys sometimes leaves in place.
function innerMessage(msg) {
  let m = (msg && msg.message) || {};
  for (let i = 0; i < 3; i++) {
    if (m.ephemeralMessage && m.ephemeralMessage.message) m = m.ephemeralMessage.message;
    else if (m.viewOnceMessage && m.viewOnceMessage.message) m = m.viewOnceMessage.message;
    else break;
  }
  return m;
}

// A status shared into a group usually arrives as a forwarded photo or
// video — no status link in the text, just the media with a "forwarded"
// mark. WhatsApp does not say "this came from a status", only that it
// was forwarded, so when anti-status is on, any forwarded photo/video
// is treated as a status share. That also catches ordinary forwarded
// photos/videos — there is no way to tell them apart.
function isForwardedStatusMedia(msg) {
  const m = innerMessage(msg);
  const media = m.imageMessage || m.videoMessage;
  if (!media) return false;
  const ci = media.contextInfo || {};
  return ci.isForwarded === true || (typeof ci.forwardingScore === 'number' && ci.forwardingScore > 0);
}

async function isGroupAdmin(sock, groupJid, userJid) {
  try {
    const meta = await sock.groupMetadata(groupJid);
    // Identify the target by every id WhatsApp might use for them.
    // A group can list a person by their LID instead of their phone
    // number, so matching on the phone number alone misses admins in
    // LID-addressed groups — the bot would stay silent even though
    // the person IS an admin. Match on phone number, LID and exact JID.
    const targetIds = new Set();
    const addTarget = (j) => { const d = digitsOf(j); if (d) targetIds.add(d); };
    addTarget(userJid);
    // When the target is the bot itself, its own LID counts too.
    if (sock && sock.user && digitsOf(userJid) === digitsOf(sock.user.id)) addTarget(sock.user.lid);
    for (const p of meta.participants || []) {
      const id = typeof p === 'string' ? p : p.id;
      if (!id) continue;
      const pIds = new Set();
      const addP = (j) => { const d = digitsOf(j); if (d) pIds.add(d); };
      addP(id);
      if (typeof p !== 'string') { addP(p.lid); addP(p.phoneNumber); }
      const isAdmin = p.admin === 'admin' || p.admin === 'superadmin' || p.isAdmin || p.isSuperAdmin;
      if (!isAdmin) continue;
      for (const t of targetIds) if (pIds.has(t)) return true;
    }
  } catch (e) { /* ignore */ }
  return false;
}

// Returns true if the message was deleted (caller should stop processing it).
// Never deletes the owner's, admins' or the bot's own messages, and never
// deletes bot commands (messages starting with the prefix).
async function checkAntiprotect(sock, msg, ctx) {
  const jid = msg.key.remoteJid;
  if (!jid || !jid.endsWith('@g.us')) return false;
  const antilink = groupToggles.isAntilinkOn(jid);
  const antistatus = groupToggles.isAntistatusOn(jid);
  if (!antilink && !antistatus) return false;
  const body = String(ctx.body || '').trim();
  // A forwarded status photo/video usually has no caption, so an empty
  // body must not stop the check — the media itself is the evidence.
  const forwardedMedia = antistatus && isForwardedStatusMedia(msg);
  if (!body && !forwardedMedia) return false;
  if (ctx.prefix && body && body.startsWith(ctx.prefix)) return false; // bot commands are not deleted
  if (ctx.isOwner || msg.key.fromMe) return false;
  const sender = msg.key.participant || msg.key.remoteJid;

  let reason = '';
  if (antilink && body && LINK_RE.test(body)) {
    // Auto-download exemption: a media link the bot can actually
    // download (TikTok, YouTube, Apple Music, MediaFire, Google Drive)
    // is never deleted — the auto-downloader handles it instead.
    // Only when auto-download is ON for this group; if it is OFF, the
    // link is treated like any other link and deleted as usual.
    const url = extractFirstUrl(body);
    if (!(url && isActionableMediaUrl(url) && groupToggles.isAutodlOn(jid))) {
      reason = 'links are not allowed in this group';
    }
  } else if (antistatus && (sender === 'status@broadcast' || (body && STATUS_LINK_RE.test(body)) || forwardedMedia)) {
    // Conservative status detection used to mean only a clear status
    // link, or a message actually sent from the status channel. Junior's
    // rule now: anybody sharing a status into the group gets it deleted.
    // A shared status is usually a forwarded photo/video, so forwarded
    // media counts as a status share (see isForwardedStatusMedia).
    reason = 'status shares are not allowed in this group';
  }
  if (!reason) return false;

  // Admins are exempt — only check when we are about to delete.
  if (await isGroupAdmin(sock, jid, sender)) return false;

  try {
    await sock.sendMessage(jid, { delete: msg.key });
  } catch (e) {
    // Deleting needs the bot to be a group admin; if it is not, just log it.
    console.log('⚠️ Antilink/antistatus delete failed:', e.message);
    return false;
  }
  try {
    const mention = String(sender).split('@')[0];
    await sock.sendMessage(jid, {
      text: `⚠️ @${mention} your message was deleted — ${reason}.`,
      mentions: [sender]
    });
  } catch (e) { /* ignore */ }
  return true;
}

function parseOnOff(arg) {
  const v = String(arg || '').toLowerCase();
  if (v === 'on' || v === 'enable' || v === '1' || v === 'yes') return true;
  if (v === 'off' || v === 'disable' || v === '0' || v === 'no') return false;
  return null;
}

function togglePlugin({ command, key, label, whenOn, whenOff }) {
  return {
    command,
    description: `${label} on/off in this group (admins/owner only)`,
    category: 'Group',
    async run(sock, msg, args, ctx) {
      const jid = msg.key.remoteJid;
      if (!ctx.isGroup) {
        await sock.sendMessage(jid, { text: '❌ This command only works in groups.' }, { quoted: msg });
        return;
      }
      const sender = msg.key.participant || msg.key.remoteJid;
      const allowed = ctx.isOwner || await isGroupAdmin(sock, jid, sender);
      if (!allowed) {
        await sock.sendMessage(jid, { text: '❌ Only group admins (or the owner) can change this.' }, { quoted: msg });
        return;
      }
      const want = parseOnOff(args[0]);
      if (want === true) {
        groupToggles.setToggle(jid, key, true);
        await sock.sendMessage(jid, { text: `🛡️ *${label} ON*\n\n${whenOn}` }, { quoted: msg });
        return;
      }
      if (want === false) {
        groupToggles.setToggle(jid, key, false);
        await sock.sendMessage(jid, { text: `🛡️ *${label} OFF*\n\n${whenOff}` }, { quoted: msg });
        return;
      }
      const cur = groupToggles.getToggle(jid, key);
      await sock.sendMessage(jid, {
        text: `🛡️ *${label}:* ${cur ? 'ON ✅' : 'OFF ❌'}\n\n• *${ctx.prefix}${command[0]} on* — turn it on\n• *${ctx.prefix}${command[0]} off* — turn it off`
      }, { quoted: msg });
    }
  };
}

const plugins = [
  togglePlugin({
    command: ['antilink'], key: 'antilink', label: 'Anti-link',
    whenOn: 'I will delete messages with links from anyone who is not an admin or the owner.',
    whenOff: 'Links are allowed in this group again.'
  }),
  togglePlugin({
    command: ['antistatus'], key: 'antistatus', label: 'Anti-status',
    whenOn: 'I will delete status shares — status links and forwarded status photos/videos — from anyone who is not an admin or the owner.',
    whenOff: 'Status shares are allowed in this group again.'
  })
];

// Helpers for the main handler (index.js) and welcome.js.
// The plugin loader only iterates the array items, so these extra
// properties do not affect plugin loading.
plugins.checkAntiprotect = checkAntiprotect;
plugins.isGroupAdmin = isGroupAdmin;

module.exports = plugins;
