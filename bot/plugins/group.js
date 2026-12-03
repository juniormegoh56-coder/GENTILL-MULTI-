// Group commands: tagall, groupinfo, groupai
const groupToggles = require('../lib/groupToggles');
const antiprotect = require('./antiprotect');

function parseOnOff(arg) {
  const v = String(arg || '').toLowerCase();
  if (v === 'on' || v === 'enable' || v === '1' || v === 'yes') return true;
  if (v === 'off' || v === 'disable' || v === '0' || v === 'no') return false;
  return null;
}

module.exports = [
  {
    command: ['groupai'],
    description: 'Let the AI chat in this group when tagged (admins/owner only)',
    category: 'Group',
    async run(sock, msg, args, ctx) {
      const jid = msg.key.remoteJid;
      if (!ctx.isGroup) {
        await sock.sendMessage(jid, { text: '❌ This command only works in groups.' }, { quoted: msg });
        return;
      }
      const sender = msg.key.participant || msg.key.remoteJid;
      const allowed = ctx.isOwner || await antiprotect.isGroupAdmin(sock, jid, sender);
      if (!allowed) {
        await sock.sendMessage(jid, { text: '❌ Only group admins (or the owner) can change this.' }, { quoted: msg });
        return;
      }
      const want = parseOnOff(args[0]);
      if (want === true) {
        groupToggles.setToggle(jid, 'groupai', true);
        await sock.sendMessage(jid, { text: `🤖 *Group AI ON*\n\nI'll chat in this group like a person — tag me, reply to me, or say my name and I'll answer.` }, { quoted: msg });
        return;
      }
      if (want === false) {
        groupToggles.setToggle(jid, 'groupai', false);
        await sock.sendMessage(jid, { text: `🤖 *Group AI OFF*\n\nI won't chat in this group anymore (commands still work).` }, { quoted: msg });
        return;
      }
      const cur = groupToggles.isGroupAiOn(jid);
      await sock.sendMessage(jid, {
        text: `🤖 *Group AI:* ${cur ? 'ON ✅' : 'OFF ❌'}\n\nTag me, reply to me, or say my name (GENTILL / Beowulf) and I'll chat like a person.\n\n• *${ctx.prefix}groupai on* — turn it on\n• *${ctx.prefix}groupai off* — turn it off`
      }, { quoted: msg });
    }
  },
  {
    command: ['tagall'],
    description: 'Mention everyone in the group',
    category: 'Group',
    async run(sock, msg, args, ctx) {
      if (!ctx.isGroup) {
        await sock.sendMessage(msg.key.remoteJid, { text: '❌ This command only works in groups.' }, { quoted: msg });
        return;
      }
      const metadata = await sock.groupMetadata(msg.key.remoteJid);
      const participants = metadata.participants || [];
      const text = args.join(' ') || '📢 Attention everyone!';
      let body = `*${text}*\n\n`;
      const mentions = [];
      for (const p of participants) {
        const jid = typeof p === 'string' ? p : p.id;
        if (!jid) continue;
        mentions.push(jid);
        body += `@${jid.split('@')[0]} `;
      }
      await sock.sendMessage(msg.key.remoteJid, { text: body, mentions }, { quoted: msg });
    }
  },
  {
    command: ['groupinfo'],
    description: 'Info about this group',
    category: 'Group',
    async run(sock, msg, args, ctx) {
      if (!ctx.isGroup) {
        await sock.sendMessage(msg.key.remoteJid, { text: '❌ This command only works in groups.' }, { quoted: msg });
        return;
      }
      const metadata = await sock.groupMetadata(msg.key.remoteJid);
      const count = (metadata.participants || []).length;
      await sock.sendMessage(msg.key.remoteJid, {
        text: `👥 *Group Info*\n\n📌 Name: ${metadata.subject}\n👤 Members: ${count}\n🆔 ID: ${metadata.id}\n📝 Description: ${metadata.desc || 'No description'}`
      }, { quoted: msg });
    }
  }
];
