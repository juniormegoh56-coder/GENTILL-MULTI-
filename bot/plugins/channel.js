// .channel — tell people to follow the BEOWULF WhatsApp channel
const CHANNEL_URL = 'https://whatsapp.com/channel/0029Vb7m8hF3GJOrQUFhjj2M';

module.exports = {
  command: ['channel', 'follow'],
  description: 'Follow our WhatsApp channel',
  category: 'General',
  async run(sock, msg, args, ctx) {
    await sock.sendMessage(msg.key.remoteJid, {
      text: `📢 *Follow the ☠️BEOWULF☠️ channel!*\n\nGet updates, news and more — tap the link and hit Follow:\n${CHANNEL_URL}`
    }, { quoted: msg });
  }
};
