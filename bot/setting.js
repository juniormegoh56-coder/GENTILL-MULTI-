// GENTILL multi-session — bot config (same settings as the live GENTILL).
// No SESSION_ID here: sessions come from the PostgreSQL store, one per
// connected WhatsApp number. Owner stays the same on every number.
module.exports = {
  BOT_NAME: process.env.BOT_NAME || 'GENTILL',
  PREFIX: process.env.PREFIX || '.',
  // Junior's rule: the bot is PUBLIC by default, so anyone can use
  // it on any connected number — that is how his old bot worked.
  // But the person who linked a number can put their own number on
  // private with .mode, so only they can use it. Each number keeps
  // its own mode, saved in the store (see lib/sessionStore.js).
  MODE: process.env.MODE || 'public', // "public": everyone can use the bot. "private": only the owner can use it.
  OWNER_NUMBER: process.env.OWNER_NUMBER || '2348030559356',
  OWNER_NAME: process.env.OWNER_NAME || '☠️BEOWULF☠️',
  // Junior's WhatsApp LID (his messages in groups arrive with this ID
  // instead of his phone number, e.g. 240561856467188@lid). The bot
  // recognises it as the owner too, so owner commands work in groups.
  // Only these numbers may reply to inbox (DM) messages. Junior's rule:
  // 2348082538687 is the AI bot number — even though the bot is
  // connected to multiple numbers, ONLY this number has the right to
  // reply to inbox messages. Every other number stays silent in DMs.
  INBOX_AI_ONLY: process.env.INBOX_AI_ONLY || '2348082538687',
  OWNER_LID: process.env.OWNER_LID || '240561856467188',
  ALWAYS_ONLINE: process.env.ALWAYS_ONLINE || 'true',
  // The bot must NOT open Junior's messages: READ_MESSAGE stays off so
  // a message stays unread until he opens it himself — that way he
  // keeps getting the notification for it, and the sender does not see
  // blue ticks from the bot. (It was 'true' before and the bot was
  // marking every message as read.)
  READ_MESSAGE: process.env.READ_MESSAGE || 'false',
  AUTO_TYPING: process.env.AUTO_TYPING || 'true',
  SEND_WELCOME: process.env.SEND_WELCOME || 'true',
  GOODBYE: process.env.GOODBYE || 'true',
  AUTO_REPLY: process.env.AUTO_REPLY || 'true',
  AUTO_STATUS_SEEN: process.env.AUTO_STATUS_SEEN || 'true',
};
