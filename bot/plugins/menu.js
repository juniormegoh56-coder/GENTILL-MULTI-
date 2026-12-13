// .menu — lists every command the bot has (with the menu picture)
const menuImageBase64 = require('../assets/menuImage.js');

module.exports = {
  command: ['menu', 'help', 'commands'],
  description: 'Show the command menu',
  category: 'General',
  async run(sock, msg, args, ctx) {
    const { prefix, botName } = ctx;
    const text =
`╔════════════════════════════╗
║   ☠️  *${botName}*  ☠️        ║
║   🔥 ALWAYS ONLINE 🔥      ║
╚════════════════════════════╝

⚔️ *GENERAL* ⚔️
━━━━━━━━━━━━━━━━━━
▸ ${prefix}menu — Show this menu
▸ ${prefix}ping — Check if the bot is alive
▸ ${prefix}alive — Bot status
▸ ${prefix}info — About this bot
▸ ${prefix}owner — Contact the owner
▸ ${prefix}mode — Switch this number public/private (you, or the owner)
▸ ${prefix}pause — Pause the bot in this chat (owner only)
▸ ${prefix}resume — Resume the bot in this chat (owner only)
▸ ${prefix}activate <number> — Mark a number as paid so it can connect (owner only)
▸ ${prefix}deactivate <number> — Remove a number's paid access (owner only)

🤖 *AI* 🤖
━━━━━━━━━━━━━━━━━━
▸ ${prefix}ai <question> — Ask the AI
▸ ${prefix}models — List the AI models the bot tries

📥 *DOWNLOAD* 📥
━━━━━━━━━━━━━━━━━━
▸ ${prefix}tiktok <url> — Download a TikTok video
▸ ${prefix}ig <url> — Instagram download (not supported)
▸ ${prefix}fb <url> — Facebook download (not supported)
▸ ${prefix}yt <url> — YouTube video info (download not supported)
▸ ${prefix}audiomack <url> — Audiomack download (not supported)
▸ ${prefix}applemusic <url> — Apple Music track preview
▸ ${prefix}mediafire <url> — MediaFire direct link
▸ ${prefix}gdrive <url> — Google Drive direct link
▸ ${prefix}autodl on|off — Auto-download pasted media links (on by default)
📥 Just paste a media link in chat and I'll download it — no command needed

🖼️ *MEDIA* 🖼️
━━━━━━━━━━━━━━━━━━
▸ ${prefix}sticker — Reply to a photo to make a sticker, or a video to make a talking sticker (I cut the best part myself) 🔊
▸ ${prefix}soundsticker — Same as .sticker on a video (talking sticker)
▸ ${prefix}toimg — Reply to a sticker to get the photo back
▸ ${prefix}mediainfo — Reply to media to see its details

🔎 *SEARCH* 🔎
━━━━━━━━━━━━━━━━━━
▸ ${prefix}search <query> — Search the web
▸ ${prefix}google <query> — Same as .search

👥 *GROUP* 👥
━━━━━━━━━━━━━━━━━━
▸ ${prefix}tagall — Mention everyone in the group
▸ ${prefix}groupinfo — Info about this group
▸ ${prefix}groupai on|off — Let me chat in the group when tagged (admins)
▸ ${prefix}welcome on|off — Welcome message when someone joins (admins)
▸ ${prefix}goodbye on|off — Goodbye message when someone leaves (admins)
▸ ${prefix}antilink on|off — Delete links from non-admins (admins)
▸ ${prefix}antistatus on|off — Delete status shares (admins)

━━━━━━━━━━━━━━━━━━
⚡ *${botName}* is always online.
💬 Just say hi — I chat like a human too.
👥 In a group, tag me or say my name and I'll join the chat.
📩 Say "tell ☠️BEOWULF☠️ ..." and I'll pass your message to him.
📢 Follow our channel: https://whatsapp.com/channel/0029Vb7m8hF3GJOrQUFhjj2M`;
    // Send the menu picture with the menu as its caption.
    // If the picture cannot be loaded, fall back to text only so .menu never breaks.
    try {
      const img = Buffer.from(menuImageBase64, 'base64');
      await sock.sendMessage(msg.key.remoteJid, { image: img, caption: text }, { quoted: msg });
    } catch (e) {
      await sock.sendMessage(msg.key.remoteJid, { text }, { quoted: msg });
    }
  }
};
