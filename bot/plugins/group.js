// Group commands: tagall, groupinfo
module.exports = [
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
