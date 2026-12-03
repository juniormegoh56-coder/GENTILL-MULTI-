// GENTILL — AI chat via Google Gemini (free tier).
// Needs a GEMINI_API_KEY env var (free key from Google AI Studio).
// The bot asks Google which models actually exist for this key and
// tries them in preference order (newest flash first) until one
// answers — no hard-coded model name, so a retired or overloaded
// model can never break it again. Models that 404 (retired for new
// users) are remembered and never retried; 503s (temporary overload)
// are retried on later messages. Each attempt times out after 12s.
// When the key is missing or every call fails, returns null (the bot
// stays silent in the inbox; the failure is logged).
const MAX_TURNS = 10; // remembered exchanges per chat
const ATTEMPT_TIMEOUT_MS = 12000;
const MAX_MODELS_PER_MESSAGE = 8;

const SYSTEM = `You are GENTILL, a friendly WhatsApp chatbot chatting with people like a normal human friend would. ` +
  `Reply short, casual and warm, 1-3 sentences, plain everyday language, an emoji now and then. ` +
  `Ask follow-up questions to keep the conversation going, remember what the person just told you, and react to it. ` +
  `You also chat inside WhatsApp groups with several people: a message may start with the name of the person talking to you — answer that person, use their name sometimes, and keep it short like a real group chat message. ` +
  `Never say you are an AI, a language model, or a bot. Never use bullet points, ` +
  `headings, or formal language. If someone asks who you are, say you are GENTILL. ` +
  `If they ask about Junior, say he is your owner. Keep every reply short enough ` +
  `to feel like a real WhatsApp message.`;

const histories = new Map(); // chatId -> [{ role, parts: [{ text }] }]
let discoveredModels = null; // ordered list of usable model names
let discoveryTried = false;
let workingModel = null; // full resource name that answered last
const retiredModels = new Set(); // models that 404d — never retry

// Chat models only: drop speech, image, video, research and tool-only models.
const NON_CHAT = /tts|image|transcribe|computer-use|robotics|deep-research|antigravity|lyria|nano-banana|clip|customtools/i;

function prefer(a, b) {
  const score = (name) => {
    const n = name.toLowerCase();
    if (/3\.[5-8]-flash/.test(n)) return 0; // newest flash family
    if (/3-flash-preview/.test(n)) return 1;
    if (/3\.1-flash/.test(n)) return 2;
    if (/flash-lite/.test(n)) return 3;
    if (/flash/.test(n)) return 4;
    if (/2\.5-pro/.test(n)) return 5;
    if (/pro/.test(n)) return 6;
    if (/gemma/.test(n)) return 7;
    return 8;
  };
  return score(a) - score(b) || a.localeCompare(b);
}

async function discoverModels(key) {
  if (discoveryTried) return discoveredModels;
  discoveryTried = true;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=100`
    );
    if (!res.ok) {
      console.log('⚠️ Gemini model list error:', res.status, (await res.text().catch(() => '')).slice(0, 200));
      return null;
    }
    const data = await res.json();
    const usable = (data.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => m.name)
      .filter(name => !NON_CHAT.test(name));
    discoveredModels = usable.sort(prefer);
    console.log('🤖 Gemini models to try:', discoveredModels.join(', '));
    return discoveredModels;
  } catch (e) {
    console.log('⚠️ Gemini model list failed:', e.message);
    return null;
  }
}

async function generateWith(key, model, contents) {
  const urlModel = model.replace(/^models\//, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${urlModel}:generateContent?key=${encodeURIComponent(key)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          system_instruction: { parts: [{ text: SYSTEM }] },
          contents,
          generationConfig: { temperature: 0.9, maxOutputTokens: 250 }
        })
      }
    );
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      console.log(`⚠️ Gemini API error: ${res.status} model=${urlModel} ${errBody.slice(0, 200)}`);
      if (res.status === 404) retiredModels.add(model);
      return null;
    }
    const data = await res.json();
    return (data?.candidates?.[0]?.content?.parts || [])
      .map(p => p.text || '').join('').trim() || null;
  } catch (e) {
    console.log(`⚠️ Gemini request failed: model=${urlModel} ${e.name === 'AbortError' ? 'timeout' : e.message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function aiChatReply(text, chatId) {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !text) return null;

  const models = await discoverModels(key);
  const tryList = [];
  if (workingModel && !retiredModels.has(workingModel)) tryList.push(workingModel);
  if (models) for (const m of models) if (!tryList.includes(m)) tryList.push(m);
  for (const name of ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.0-flash']) {
    const full = 'models/' + name;
    if (!tryList.includes(full)) tryList.push(full);
  }

  const history = histories.get(chatId) || [];
  history.push({ role: 'user', parts: [{ text }] });
  const contents = history.slice(-MAX_TURNS * 2);

  for (const model of tryList.slice(0, MAX_MODELS_PER_MESSAGE)) {
    if (retiredModels.has(model)) continue;
    const reply = await generateWith(key, model, contents);
    if (!reply) continue;
    workingModel = model;
    console.log('🤖 Gemini answered with model:', model.replace(/^models\//, ''));
    history.push({ role: 'model', parts: [{ text: reply }] });
    histories.set(chatId, history.slice(-MAX_TURNS * 2));
    return reply;
  }
  history.pop();
  return null;
}

// List the models the bot tries, in the order it tries them.
// Used by the .models command. Returns null when no key is set.
async function listModels() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  const models = await discoverModels(key);
  const tryList = [];
  if (workingModel && !retiredModels.has(workingModel)) tryList.push(workingModel);
  if (models) for (const m of models) if (!tryList.includes(m)) tryList.push(m);
  for (const name of ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.0-flash']) {
    const full = 'models/' + name;
    if (!tryList.includes(full)) tryList.push(full);
  }
  return {
    working: workingModel ? workingModel.replace(/^models\//, '') : null,
    models: tryList.filter(m => !retiredModels.has(m)).slice(0, MAX_MODELS_PER_MESSAGE).map(m => m.replace(/^models\//, ''))
  };
}

module.exports = { aiChatReply, listModels };
