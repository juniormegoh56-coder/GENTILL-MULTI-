// AI commands: .ai (ask Gemini) and .models (list the models the bot tries)
const { aiChatReply, listModels } = require('../lib/aiChat');

module.exports = [
  {
    command: ['ai'],
    description: 'Ask the AI a question',
    category: 'AI',
    async run(sock, msg, args, ctx) {
      const q = args.join(' ').trim();
      const jid = msg.key.remoteJid;
      if (!q) {
        await sock.sendMessage(jid, {
          text: `🤖 *Ask AI*\n\nUsage: *${ctx.prefix}ai <your question>*\nExample: *${ctx.prefix}ai What is the capital of France?*`
        }, { quoted: msg });
        return;
      }
      let answer = null;
      try { answer = await aiChatReply(q, jid); } catch (e) { console.log('⚠️ .ai failed:', e.message); }
      if (!answer) {
        await sock.sendMessage(jid, { text: '🤖 Sorry, the AI is unavailable right now. Please try again later.' }, { quoted: msg });
        return;
      }
      await sock.sendMessage(jid, { text: answer }, { quoted: msg });
    }
  },
  {
    command: ['models'],
    description: 'List the AI models the bot tries',
    category: 'AI',
    async run(sock, msg, args, ctx) {
      const jid = msg.key.remoteJid;
      let info = null;
      try { info = await listModels(); } catch (e) { console.log('⚠️ .models failed:', e.message); }
      if (!info) {
        await sock.sendMessage(jid, { text: '🤖 AI is not set up on this bot (no Gemini API key).' }, { quoted: msg });
        return;
      }
      const lines = info.models.map((m, i) => `${i + 1}. ${m}${info.working === m ? ' ✅ (in use)' : ''}`);
      await sock.sendMessage(jid, {
        text: `🤖 *AI models ${ctx.botName} tries*\n\n${lines.join('\n') || 'No models found.'}\n\nThe bot tries them in this order until one answers.`
      }, { quoted: msg });
    }
  }
];
