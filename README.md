# GENTILL multi-session — one bot, any amount of WhatsApp numbers

Junior's goal: **any amount of numbers will be able to connect with the bot.**

## How it works

One Render service (free tier) runs three things in a single Node process:

1. **The session runner** (`lib/runner.js`) — at startup it loads every saved
   WhatsApp session from PostgreSQL and starts one Baileys socket per number.
   Every 2 minutes it re-checks the store, so a number paired on Telegram
   goes live without a restart or redeploy.
2. **The Telegram pairing bot** (`lib/pairing.js`) — send a WhatsApp number on
   Telegram, get a pairing code, enter it in WhatsApp. When the link
   completes, the session is **saved** and a live GENTILL socket starts for
   that number right away.
3. **A web server** — health check at `/`, connected numbers at `/status`
   (numbers and states only, never credentials).

Each connected number runs the **full GENTILL behaviour** (`bot/core.js`):
`.menu`, all commands, Gemini AI inbox chat, private mode, `.pause`/`.resume`,
the "tell Junior ..." message relay, group welcome/goodbye, anti-link /
anti-status, and auto-download. The owner number stays **2348030559356** on
every number, and each number sends the owner its own "CONNECTED
SUCCESSFULLY" message when it comes online.

## How a number connects (end to end)

1. Open the Telegram pairing bot and send `/start`.
2. Send a WhatsApp number (country code, no `+`, e.g. `2348030559356`).
3. Telegram replies with a WhatsApp pairing code.
4. On that phone, open WhatsApp → Linked Devices → Link a device →
   Link with phone number → enter the code (within 3 minutes).
5. Telegram says `✅ <number> is now connected to GENTILL`. The number is
   live immediately — send `.menu` to it on WhatsApp to check.
6. Send `/numbers` on Telegram any time to see all connected numbers.

Repeat for as many numbers as you like — there is no limit. A number that
is logged out on WhatsApp is removed automatically and can simply pair
again.

## How sessions persist

Render's free-tier disk is wiped on restart/sleep, so sessions are **not**
stored on disk. Each number's Baileys auth state (creds + signal keys) is
serialised into one blob and stored in the `whatsapp_sessions` table in
PostgreSQL (one row per number). Every auth change is written back to the
table, so a restart restores every number automatically.

- With `SESSION_ENCRYPTION_KEY` set, blobs are encrypted with AES-256-GCM.
- Without it, blobs are only base64-encoded (the service logs a warning).
- No credential, pairing code, phone number, or token is ever written to a
  log. The `auth_blob` column value never leaves the store except into the
  in-memory Baileys socket for that number.
- No session credential is ever in a file, a GitHub repo, or chat.

## Setup (Render)

1. Push this folder to a GitHub repo and create a Render Blueprint from it
   (`render.yaml` creates the web service + the free PostgreSQL database).
2. In the Render dashboard, set the environment variables:
   - `TELEGRAM_BOT_TOKEN` — from @BotFather (required)
   - `GEMINI_API_KEY` — free Google AI Studio key, for the AI inbox chat
     (optional; without it the bot stays silent in inbox chat)
   - `SESSION_ENCRYPTION_KEY` — any long random string, to encrypt stored
     sessions (optional but recommended; **keep it safe — if it is lost or
     changed, saved sessions cannot be decrypted and every number must
     pair again**)
   - `DATABASE_URL` is wired automatically from the Blueprint database.
3. Deploy. Open `/status` on the service URL to see connected numbers.

## What changed vs the live GENTILL bot

- The live bot (`GENTILL_BOT`) runs **one** session from a `SESSION_ID` env
  var. This service runs **one socket per stored session** instead.
- The standalone Telegram pairing bot **deleted** the auth state after
  issuing a code, so a successful pairing was lost. This service **saves**
  it — that is the gap this design closes.
- The bot code itself (`bot/plugins/`, `bot/lib/`, `bot/assets/`) is copied
  verbatim from the live GENTILL bot. One note: the copy includes the
  auto-download feature (paste a media link, the bot downloads it), which
  is currently on hold for the live bot — it is on by default here and can
  be switched off per group with `.autodl off`.
- Per-number state (mode, paused chats) is separate for each number: pausing
  the bot in a chat on one number does not affect the other numbers.
- Free-tier limits still apply: the service sleeps after ~15 minutes idle
  (first message after sleep is slow), and the free PostgreSQL database
  expires after 90 days — upgrade it or export the sessions before then,
  or every number must pair again.

## Files

- `index.js` — entry point: env checks, web server, store + runner + pairing bot
- `lib/sessionStore.js` — PostgreSQL store (save/list/get/delete, auth-dir serialise, AES-256-GCM)
- `lib/runner.js` — starts one socket per stored session, polls for new ones
- `lib/pairing.js` — Telegram bot: pairing codes that SAVE the session
- `bot/core.js` — the per-number GENTILL engine (refactored live index.js)
- `bot/setting.js` — bot config (owner, prefix, mode; no SESSION_ID)
- `bot/plugins/`, `bot/lib/`, `bot/assets/` — GENTILL bot code, copied verbatim
