// Group protection: .antilink and .antistatus (group admins / owner only).
// When ON, the bot deletes offending messages from non-admins.
// Toggles live in memory (lib/groupToggles.js) and reset on restart.
// This module also exports checkAntiprotect(), which the main message
// handler in index.js calls, and isGroupAdmin(), shared with welcome.js.
const groupToggles = require('../lib/groupToggles');
const { extractFirstUrl, isActionableMediaUrl } = require('../lib/mediaLinks');

const LINK_RE = /(https?:\/\/[^\s]+|www\.[^\s]+|\b(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|buff\.ly|rebrand\.ly|cutt\.ly|shorte\.st|adf\.ly|wa\.me|chat\.whatsapp\.com)\/[^\s]*)/i;
const STATUS_LINK_RE = /(status\.whatsapp\.com|whatsapp\.com\/status|wa\.me\/status)/i;

async function isGroupAdmin(sock, groupJid, userJid) {
  try {
    const meta = await sock.groupMetadata(groupJid);
    const me = String(userJid || '').split('@')[0].split(':')[0];
    for (const p of meta.participants || []) {
      const id = typeof p === 'string' ? p : p.id;
      if (!id) continue;
      const num = String(id).split('@')[0].split(':')[0];
      if ((id === userJid || num === me) && (p.admin === 'admin' || p.admin === 'superadmin')) return true;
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
  if (!body) return false;
  if (ctx.prefix && body.startsWith(ctx.prefix)) return false; // bot commands are not deleted
  if (ctx.isOwner || msg.key.fromMe) return false;
  const sender = msg.key.participant || msg.key.remoteJid;

  let reason = '';
  if (antilink && LINK_RE.test(body)) {
    // Auto-download exemption: a media link the bot can actually
    // download (TikTok, YouTube, Apple Music, MediaFire, Google Drive)
    // is never deleted — the auto-downloader handles it instead.
    // Only when auto-download is ON for this group; if it is OFF, the
    // link is treated like any other link and deleted as usual.
    const url = extractFirstUrl(body);
    if (!(url && isActionableMediaUrl(url) && groupToggles.isAutodlOn(jid))) {
      reason = 'links are not allowed in this group';
    }
  } else if (antistatus && (sender === 'status@broadcast' || STATUS_LINK_RE.test(body))) {
    // Conservative status detection: only a clear status link, or a
    // message actually sent from the status channel. Normal chat,
    // forwards and ordinary links are never deleted by this rule.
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
    whenOn: 'I will delete status shares (status links) from anyone who is not an admin or the owner.',
    whenOff: 'Status shares are allowed in this group again.'
  })
];

// Helpers for the main handler (index.js) and welcome.js.
// The plugin loader only iterates the array items, so these extra
// properties do not affect plugin loading.
plugins.checkAntiprotect = checkAntiprotect;
plugins.isGroupAdmin = isGroupAdmin;

module.exports = plugins;
