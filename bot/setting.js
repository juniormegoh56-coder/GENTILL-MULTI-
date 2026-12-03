// GENTILL multi-session — bot config (same settings as the live GENTILL).
// No SESSION_ID here: sessions come from the PostgreSQL store, one per
// connected WhatsApp number. Owner stays the same on every number.
module.exports = {
  BOT_NAME: process.env.BOT_NAME || 'GENTILL',
  PREFIX: process.env.PREFIX || '.',
  MODE: process.env.MODE || 'private', // "private": only the owner can use the bot. "public": everyone can.
  OWNER_NUMBER: process.env.OWNER_NUMBER || '2348030559356',
  OWNER_NAME: process.env.OWNER_NAME || '☠️BEOWULF☠️',
  // Junior's WhatsApp LID (his messages in groups arrive with this ID
  // instead of his phone number, e.g. 240561856467188@lid). The bot
  // recognises it as the owner too, so owner commands work in groups.
  // Numbers whose inbox (DM) AI chat is OFF — they only chat in groups.
  // Junior: the AI bot 2348082538687 must not reply in the inbox, only in groups.
  INBOX_AI_OFF: process.env.INBOX_AI_OFF || '2348082538687',
  OWNER_LID: process.env.OWNER_LID || '240561856467188',
  ALWAYS_ONLINE: process.env.ALWAYS_ONLINE || 'true',
  READ_MESSAGE: process.env.READ_MESSAGE || 'true',
  AUTO_TYPING: process.env.AUTO_TYPING || 'true',
  SEND_WELCOME: process.env.SEND_WELCOME || 'true',
  GOODBYE: process.env.GOODBYE || 'true',
  AUTO_REPLY: process.env.AUTO_REPLY || 'true',
  AUTO_STATUS_SEEN: process.env.AUTO_STATUS_SEEN || 'true',
};
