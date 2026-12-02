// Group utilities: .welcome and .goodbye toggles (group admins / owner only).
// Toggles live in memory (lib/groupToggles.js) and reset on restart.
const groupToggles = require('../lib/groupToggles');
const { isGroupAdmin } = require('./antiprotect');

function parseOnOff(arg) {
  const v = String(arg || '').toLowerCase();
  if (v === 'on' || v === 'enable' || v === '1' || v === 'yes') return true;
  if (v === 'off' || v === 'disable' || v === '0' || v === 'no') return false;
  return null;
}

function togglePlugin({ command, key, label, whenOn, whenOff }) {
  return {
    command,
    description: `${label} message on/off in this group (admins/owner only)`,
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
        await sock.sendMessage(jid, { text: `✅ *${label} ON*\n\n${whenOn}` }, { quoted: msg });
        return;
      }
      if (want === false) {
        groupToggles.setToggle(jid, key, false);
        await sock.sendMessage(jid, { text: `❌ *${label} OFF*\n\n${whenOff}` }, { quoted: msg });
        return;
      }
      const cur = groupToggles.getToggle(jid, key);
      const state = key === 'welcome' || key === 'goodbye'
        ? (cur === null ? 'default (on)' : (cur ? 'ON ✅' : 'OFF ❌'))
        : (cur ? 'ON ✅' : 'OFF ❌');
      await sock.sendMessage(jid, {
        text: `👋 *${label}:* ${state}\n\n• *${ctx.prefix}${command[0]} on* — turn it on\n• *${ctx.prefix}${command[0]} off* — turn it off`
      }, { quoted: msg });
    }
  };
}

module.exports = [
  togglePlugin({
    command: ['welcome'], key: 'welcome', label: 'Welcome message',
    whenOn: 'I will greet new members when they join this group.',
    whenOff: 'I will not greet new members anymore.'
  }),
  togglePlugin({
    command: ['goodbye'], key: 'goodbye', label: 'Goodbye message',
    whenOn: 'I will say goodbye when someone leaves this group.',
    whenOff: 'I will not say goodbye when someone leaves anymore.'
  })
];
