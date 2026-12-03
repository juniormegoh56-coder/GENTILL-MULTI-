// ============================================================
// GENTILL multi-session — one bot, ANY amount of WhatsApp numbers.
//
// One Node process runs three things:
//   1. The session runner: loads every saved WhatsApp session from
//      PostgreSQL and runs one Baileys socket per number, each with
//      the full GENTILL behaviour (menu, commands, AI inbox chat,
//      per-number public/private mode, pause/resume, message relay).
//   2. The Telegram pairing bot: send a WhatsApp number, get a
//      pairing code, enter it in WhatsApp — that number is saved to
//      the store and goes live on GENTILL right away.
//   3. A small web server: health check + a status page showing
//      which numbers are connected (numbers and states only —
//      never any credential).
//
// Required env vars (set on Render, never in a file):
//   DATABASE_URL         — PostgreSQL connection string (from the
//                          Blueprint database below)
//   TELEGRAM_BOT_TOKEN   — the Telegram bot token from @BotFather
// Optional:
//   GEMINI_API_KEY       — Gemini key for the AI inbox chat; without
//                          it the bot stays silent in the inbox
//   SESSION_ENCRYPTION_KEY — encrypts stored sessions; without it
//                          sessions are only base64-encoded
//   PAYSTACK_SECRET_KEY  — Paystack live secret key for the ₦1,000
//                          one-time connector fee; without it the
//                          payment gate stays OFF and pairing is free
//   OWNER_NUMBER, BOT_NAME, PREFIX, MODE — as in the live GENTILL
// ============================================================
const express = require('express');

// Env checks FIRST, before requiring anything that loads plugins or
// opens a database pool, so a missing variable fails fast and cleanly.
if (!process.env.DATABASE_URL) {
  console.error('ERROR: DATABASE_URL is not set. Set the DATABASE_URL environment variable to your PostgreSQL connection string and restart.');
  process.exit(1);
}
if (!process.env.TELEGRAM_BOT_TOKEN) {
  console.error('ERROR: TELEGRAM_BOT_TOKEN is not set. Set the TELEGRAM_BOT_TOKEN environment variable to your Telegram bot token (from @BotFather) and restart.');
  process.exit(1);
}

const store = require('./lib/sessionStore');
const runner = require('./lib/runner');
// The Paystack module is local-only (the paywall is paused) and is NOT
// pushed to the repo — so this require is optional, the same fail-open
// pattern as lib/pairing.js. If it is absent, pairing stays free and
// the webhook route is simply not registered; the bot still starts.
let payments = null;
try {
  payments = require('./lib/payments');
} catch (e) {
  console.log('[pay] payments module not present — payment gate off, pairing stays free for now');
}
const { startPairingBot, sendTelegramMessage } = require('./lib/pairing');

const PORT = process.env.PORT || 3000;

async function main() {
  // Web server first, so Render's health check passes while the
  // sessions connect.
  const app = express();
  app.get('/', (_req, res) => {
    const sessions = runner.status();
    res.json({ ok: true, bot: 'GENTILL multi-session', connectedNumbers: sessions.length, sessions });
  });
  app.get('/ping', (_req, res) => res.json({ status: 'online', bot: 'GENTILL multi-session' }));
  app.get('/status', (_req, res) => res.json({ sessions: runner.status() }));
  // Paystack webhook — only when the payments module is present.
  // The signature is checked against the RAW body, so this route
  // gets express.raw() and no JSON parser runs before it. (No global
  // JSON parser is registered in this service, and none must be added
  // above this route.) Set the webhook URL in the Paystack dashboard to:
  //   https://gentill-multisession.onrender.com/paystack/webhook
  if (payments) {
    app.post('/paystack/webhook', express.raw({ type: 'application/json' }), (req, res) => {
      payments.handlePaystackWebhook(req, res, sendTelegramMessage);
    });
  }
  app.listen(PORT, () => console.log(`Health endpoint listening on port ${PORT}`));

  await store.initStore();
  if (payments) await payments.initPayments();
  await runner.start();
  startPairingBot(runner);

  console.log('GENTILL multi-session service started.');
}

main().catch((err) => {
  console.error('❌ Failed to start GENTILL multi-session:', err && err.message ? err.message : err);
  process.exit(1);
});

// Clean shutdown: stop all WhatsApp sockets.
process.on('SIGTERM', async () => {
  console.log('SIGTERM received — stopping sessions...');
  try { await runner.stop(); } catch (_) { /* ignore */ }
  process.exit(0);
});
