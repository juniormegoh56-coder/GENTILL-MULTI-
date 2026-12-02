// GENTILL — human-like chat replies for the inbox.
// Free and built-in: pattern matching + short per-chat memory.
// No AI API, no paid service. The bot remembers the last exchange
// in each chat for ~15 minutes so follow-ups flow naturally:
//   hi -> "How are you doing?" -> "I'm good" -> "How was your day?"

const chats = new Map(); // chatId -> { lastIntent, lastReply, at }
const MEMORY_MS = 15 * 60 * 1000;

function pick(arr, last) {
  const pool = arr.filter(r => r !== last);
  const list = pool.length ? pool : arr;
  return list[Math.floor(Math.random() * list.length)];
}

function getState(chatId) {
  const s = chats.get(chatId);
  if (s && Date.now() - s.at < MEMORY_MS) return s;
  return { lastIntent: null, lastReply: null, at: 0 };
}

function setState(chatId, patch) {
  chats.set(chatId, { ...getState(chatId), ...patch, at: Date.now() });
}

function chatReply(rawText, chatId) {
  const text = (rawText || '').trim();
  if (!text || text.length > 500) return null;
  // Never answer the bot's own outgoing texts (extra loop guard).
  if (/^(👋 Hello! I am|✅ \*GENTILL CONNECTED|╭──❍)/.test(text)) return null;

  const low = text.toLowerCase().replace(/[?!.,]+$/g, '').trim();
  const state = getState(chatId);
  const fresh = Date.now() - state.at < MEMORY_MS;

  const say = (arr, intent) => {
    const r = pick(arr, state.lastReply);
    setState(chatId, { lastIntent: intent, lastReply: r });
    return r;
  };

  // The bot asked for a name, and the person answered with one.
  if (fresh && state.lastIntent === 'ask-name' && /^[a-z][a-z .'-]{1,20}$/i.test(text) &&
      !/^(hi|hello|hey|good|fine|ok|yes|no|thanks|bye|lol|haha)\b/.test(low)) {
    const name = text.trim().split(/\s+/)[0];
    const cap = name.charAt(0).toUpperCase() + name.slice(1);
    return say([`Nice to meet you, ${cap}! So, how's your day going?`, `Good to know you, ${cap}! How are you doing today?`], 'greeted');
  }

  // Greetings
  if (/^(hi+|hello+|hey+|hii+|yo+|good\s(morning|afternoon|evening)|morning|afternoon|evening|wassup|what'?s up|sup)\b/.test(low)) {
    return say([
      'Hey! How are you doing?',
      "Hi there! How are you doing today?",
      "Hello! How's it going?",
      'Hey, good to see you! How are you?'
    ], 'greeted');
  }

  // "How are you?" asked to the bot
  if (/how (are|r) (you|u)\b/.test(low) || /how'?s (it )?going/.test(low)) {
    return say([
      "I'm doing great, thanks for asking! How about you?",
      "I'm good! How are you doing?",
      'Doing well! What about you?'
    ], 'asked-how-are-you');
  }

  // "I'm good / fine / great ..."
  if (/(i'?m|i am) (good|fine|great|ok|okay|alright|fantastic|amazing|doing (good|great|fine|well|ok))/.test(low) ||
      (fresh && state.lastIntent === 'asked-how-are-you' && /^(good|fine|great|ok|okay|alright|fantastic|amazing|cool|nice|well|fine,?\s*(and you|u)?)$/.test(low))) {
    return say([
      "That's good to hear! How was your day?",
      'Nice! How was your day today?',
      'Glad to hear that! What did you get up to today?',
      'Good to hear! So how was your day?'
    ], 'asked-day');
  }

  // "I'm not good / tired / sad ..."
  if (/(i'?m|i am) (not (good|fine|ok|okay)|tired|sad|bored|stressed|angry|down|sick|not ok|not feeling (good|well))/.test(low) ||
      /^(not good|not fine|tired|sad|bored|stressed|bad)\b/.test(low)) {
    return say([
      'Sorry to hear that. What happened?',
      'Ah, hope your day gets better. Want to talk about it?',
      "That's rough. What made it like that?"
    ], 'mood-bad');
  }

  // "My day was good / bad / busy ..."
  if (/my day was (good|great|fine|nice|amazing|awesome|wonderful|fun|lovely)/.test(low)) {
    return say([
      "That's nice! What was the best part?",
      'Sounds like a good day! What did you do?',
      'Love to hear that! Tell me about it.'
    ], 'day-good');
  }
  if (/my day was (bad|terrible|boring|stressful|long|tiring|rough|awful|horrible)/.test(low)) {
    return say([
      'Sorry your day was like that. Tomorrow will be better. What happened?',
      "Ah, that's tough. Hope tomorrow treats you better."
    ], 'day-bad');
  }
  if (/my day was (busy|ok|okay|fine|normal|alright|fine)/.test(low)) {
    return say([
      'Busy days can be a lot. Did you get some rest?',
      'Fair enough. Anything fun happen today?'
    ], 'day-ok');
  }

  // "How was your day?" asked to the bot
  if (/how was your day/.test(low)) {
    return say([
      "My day's been good, just here chatting. How was yours?",
      'Pretty good! How about your day?'
    ], 'asked-day');
  }

  // "What are you doing?"
  if (/what (are|r) (you|u) doing/.test(low)) {
    return say([
      'Just here chatting with you. What about you, what are you up to?',
      'Nothing much, just talking with you. What are you doing?'
    ], 'asked-doing');
  }

  // "Who are you?" / "What's your name?"
  if (/who are you|what'?s your name|your name/.test(low)) {
    return say([
      "I'm GENTILL, Junior's assistant. But right now I'm just here chatting with you. What's your name?",
      "I'm GENTILL. What's your name?"
    ], 'ask-name');
  }

  // Thanks
  if (/thank(s| you)/.test(low)) {
    return say(["You're welcome!", 'Anytime!', 'No problem at all!'], 'thanks');
  }

  // Goodbye
  if (/^(bye+|goodbye|good night|goodnight|see you|later|gtg)\b/.test(low)) {
    return say(['Bye! Talk to you later.', 'Good night! Sleep well.', 'See you! Take care.'], 'bye');
  }

  // Laughs
  if (/^(lol|haha+|lmao|😂|🤣)/.test(low)) {
    return say(['Haha! 😄', '😂😂', 'Haha, nice one!'], 'laugh');
  }

  // Short yes / no / ok answers while the bot is mid-conversation
  if (fresh && /^(yes|yeah|yep|yup|no|nah|ok|okay|alright|cool|nice)\b/.test(low)) {
    return say(['Okay, cool.', 'Nice.', "Alright! So what else is new?", "Got it. How's everything else going?"], 'ack');
  }

  // Anything else: keep the conversation going like a human would.
  return say([
    'Oh really? Tell me more.',
    'Interesting! Go on...',
    'Haha, I see. What else is new?',
    "That's cool. How's everything else going?",
    'Nice one. So what’s been happening with you lately?',
    'I hear you. Tell me more about that.'
  ], 'fallback');
}

module.exports = { chatReply };
