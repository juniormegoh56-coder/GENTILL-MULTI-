// GENTILL — group AI triggers.
// The bot chats in a group like a normal human would: it only joins in
// when someone talks TO it — tagged, replied to, or called by name.
// It never answers every message: that would spam the group and burn
// the free Gemini quota. Toggle per group with .groupai on|off
// (group admins / owner only). Paused chats stay silent.
function numberOf(jid) {
  return String(jid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

function contextInfoOf(msg) {
  const m = msg.message || {};
  return (
    m.extendedTextMessage?.contextInfo ||
    m.imageMessage?.contextInfo ||
    m.videoMessage?.contextInfo ||
    m.documentMessage?.contextInfo ||
    null
  );
}

function isBotMentioned(msg, botNumber) {
  const ctx = contextInfoOf(msg);
  const mentioned = ctx?.mentionedJid || [];
  return mentioned.some((j) => numberOf(j) === String(botNumber));
}

function isReplyToBot(msg, botNumber) {
  const ctx = contextInfoOf(msg);
  if (!ctx?.quotedMessage) return false;
  return numberOf(ctx.participant) === String(botNumber);
}

function isNameCalled(body) {
  return /\b(gentill|beowulf)\b/i.test(String(body || ''));
}

// One decision for the main handler: should the AI answer this group message?
function shouldReplyInGroup(msg, botNumber, body) {
  if (!msg || msg.key?.fromMe) return false;
  if (!body || !String(body).trim()) return false;
  return isBotMentioned(msg, botNumber) || isReplyToBot(msg, botNumber) || isNameCalled(body);
}

module.exports = { numberOf, isBotMentioned, isReplyToBot, isNameCalled, shouldReplyInGroup };
