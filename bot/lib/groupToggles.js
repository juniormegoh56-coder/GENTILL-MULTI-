// GENTILL — per-group toggles (welcome / goodbye / antilink / antistatus / autodl / groupai).
// In-memory only. group_settings.json is not read by any code in this
// bot, so there is no file persistence for these toggles: they reset
// when the bot restarts. Keep it that way — do not invent a new
// persistence layer.
const toggles = new Map(); // groupJid -> { welcome, goodbye, antilink, antistatus, autodl, groupai }

function get(jid) {
  if (!toggles.has(jid)) {
    toggles.set(jid, { welcome: null, goodbye: null, antilink: false, antistatus: false, autodl: true, groupai: true });
  }
  return toggles.get(jid);
}

function setToggle(jid, key, value) { get(jid)[key] = value; }
function getToggle(jid, key) { return get(jid)[key]; }

// Welcome/goodbye fall back to the global setting when never toggled.
function isWelcomeOn(jid, globalDefault) {
  const v = get(jid).welcome;
  return v === null || v === undefined ? !!globalDefault : !!v;
}
function isGoodbyeOn(jid, globalDefault) {
  const v = get(jid).goodbye;
  return v === null || v === undefined ? !!globalDefault : !!v;
}
function isAntilinkOn(jid) { return !!get(jid).antilink; }
function isAntistatusOn(jid) { return !!get(jid).antistatus; }
// Auto-download is ON by default; `!== false` keeps it on for any
// toggle entry created before this key existed.
function isAutodlOn(jid) { return get(jid).autodl !== false; }
// Group AI is ON by default; `!== false` keeps it on for any toggle
// entry created before this key existed.
function isGroupAiOn(jid) { return get(jid).groupai !== false; }

module.exports = { get, setToggle, getToggle, isWelcomeOn, isGoodbyeOn, isAntilinkOn, isAntistatusOn, isAutodlOn, isGroupAiOn };
