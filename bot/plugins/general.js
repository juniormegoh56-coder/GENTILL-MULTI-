// General commands: ping, alive, info, owner
const startTime = Date.now();

function uptime() {
  const s = Math.floor((Date.now() - startTime) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}h ${m}m ${sec}s`;
}

module.exports = [
  {
    command: ['ping'],
    description: 'Check if the bot is alive',
    category: 'General',
    async run(sock, msg, args, ctx) {
      const t0 = Date.now();
      await sock.sendMessage(msg.key.remoteJid, { text: '🏓 Pong!' }, { quoted: msg });
      await sock.sendMessage(msg.key.remoteJid, { text: `⚡ Speed: ${Date.now() - t0}ms\n⏱ Uptime: ${uptime()}` }, { quoted: msg });
    }
  },
  {
    command: ['alive'],
    description: 'Bot status',
    category: 'General',
    async run(sock, msg, args, ctx) {
      await sock.sendMessage(msg.key.remoteJid, {
        text: `✅ *${ctx.botName} is ALIVE*\n\n🟢 Status: Online\n⏱ Uptime: ${uptime()}\n📩 Works in groups and inbox\n\nSend *${ctx.prefix}menu* for commands.`
      }, { quoted: msg });
    }
  },
  {
    command: ['info'],
    description: 'About this bot',
    category: 'General',
    async run(sock, msg, args, ctx) {
      await sock.sendMessage(msg.key.remoteJid, {
        text: `🤖 *${ctx.botName}*\n\n• WhatsApp bot built with Baileys\n• Replies in groups and private chats\n• Always online\n• Prefix: ${ctx.prefix}\n• Owner: ${ctx.ownerName || '☠️BEOWULF☠️'} (${ctx.ownerJid.split('@')[0]})\n\nSend *${ctx.prefix}menu* to see commands.`
      }, { quoted: msg });
    }
  },
  {
    command: ['owner'],
    description: 'Contact the owner',
    category: 'General',
    async run(sock, msg, args, ctx) {
      await sock.sendMessage(msg.key.remoteJid, {
        text: `👑 *Owner:* ${ctx.ownerName || '☠️BEOWULF☠️'}\n📱 Number: ${ctx.ownerJid.split('@')[0]}\n\nwa.me/${ctx.ownerJid.split('@')[0]}`
      }, { quoted: msg });
    }
  },
  {
    command: ['pause'],
    description: 'Pause the bot in this chat so you can talk yourself (owner only)',
    category: 'General',
    async run(sock, msg, args, ctx) {
      if (!ctx.isOwner) {
        await sock.sendMessage(msg.key.remoteJid, { text: '❌ Only the owner can pause the bot.' }, { quoted: msg });
        return;
      }
      const chatJid = msg.key.remoteJid;
      if (ctx.isChatPaused(chatJid)) {
        await sock.sendMessage(msg.key.remoteJid, { text: '⏸️ This chat is already paused. Send *.resume* to bring me back.' }, { quoted: msg });
        return;
      }
      ctx.setChatPaused(chatJid, true);
      await sock.sendMessage(msg.key.remoteJid, {
        text: `⏸️ *Chat paused*\n\nI won't reply in this chat anymore — it's all yours now.\nSend *${ctx.prefix}resume* here when you want me back.`
      }, { quoted: msg });
    }
  },
  {
    command: ['resume'],
    description: 'Resume the bot in this chat after a pause (owner only)',
    category: 'General',
    async run(sock, msg, args, ctx) {
      if (!ctx.isOwner) {
        await sock.sendMessage(msg.key.remoteJid, { text: '❌ Only the owner can resume the bot.' }, { quoted: msg });
        return;
      }
      const chatJid = msg.key.remoteJid;
      if (!ctx.isChatPaused(chatJid)) {
        await sock.sendMessage(msg.key.remoteJid, { text: '▶️ This chat is not paused — I am already replying here.' }, { quoted: msg });
        return;
      }
      ctx.setChatPaused(chatJid, false);
      await sock.sendMessage(msg.key.remoteJid, {
        text: `▶️ *Chat resumed*\n\nI'm back — I'll reply in this chat again.`
      }, { quoted: msg });
    }
  },
  {
    command: ['mode'],
    description: 'Show or switch this number between public and private (you, or the owner)',
    category: 'General',
    async run(sock, msg, args, ctx) {
      // Who may change THIS number's mode: Junior (the owner of the
      // whole bot) or the person who linked this number. A stranger
      // may not switch someone else's number — and this only ever
      // affects the number the message was sent to.
      if (!ctx.isOwner && !ctx.isSessionOwner) {
        await sock.sendMessage(msg.key.remoteJid, { text: '❌ Only the person who linked this number can change its mode.' }, { quoted: msg });
        return;
      }
      const want = (args[0] || '').toLowerCase();
      if (want === 'public' || want === 'private') {
        ctx.setMode(want);
        await sock.sendMessage(msg.key.remoteJid, {
          text: want === 'private'
            ? `🔒 *Private mode ON for this number*\n\nOnly you can use ${ctx.botName} on this number now. Other people's messages will be ignored.\n\nSend *${ctx.prefix}mode public* to open it up again.`
            : `🌍 *Public mode ON for this number*\n\nEveryone can use ${ctx.botName} on this number now.\n\nSend *${ctx.prefix}mode private* to make it yours only again.`
        }, { quoted: msg });
        return;
      }
      await sock.sendMessage(msg.key.remoteJid, {
        text: `⚙️ *This number is on ${ctx.mode} mode*\n\n• *${ctx.prefix}mode private* — only you can use the bot on this number\n• *${ctx.prefix}mode public* — everyone can use the bot on this number`
      }, { quoted: msg });
    }
  }
];
