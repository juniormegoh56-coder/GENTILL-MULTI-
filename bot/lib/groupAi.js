// GENTILL — group AI triggers.
// The bot chats in a group like a normal human would: it only joins in
// when someone talks TO it — tagged, or called by name. Nothing else:
// not a plain "hi", not a reply to one of its messages. That is
// Junior's rule: only a tag or its name gets a reply in a group.
// Toggle per group with .groupai on|off (group admins / owner only).
// Paused chats stay silent.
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

function isNameCalled(body) {
  return /\b(gentill|beowulf)\b/i.test(String(body || ''));
}

// One decision for the main handler: should the AI answer this group message?
function shouldReplyInGroup(msg, botNumber, body) {
  if (!msg || msg.key?.fromMe) return false;
  if (!body || !String(body).trim()) return false;
  return isBotMentioned(msg, botNumber) || isNameCalled(body);
}

module.exports = { numberOf, isBotMentioned, isNameCalled, shouldReplyInGroup };
