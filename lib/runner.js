// GENTILL multi-session — session runner.
//
// Owns every live WhatsApp socket. At startup it loads ALL saved
// sessions from the PostgreSQL store and starts one Baileys socket
// per number. Every 2 minutes it re-checks the store and starts a
// socket for any session that appeared since (e.g. a number that was
// just paired on Telegram), so new numbers go live without a restart
// or redeploy. The pairing flow also calls startSession() directly
// right after saving, so a freshly paired number is live in seconds.
//
// Sessions live in memory + the store only. Each session's Baileys
// auth files live in a per-number temp dir (restored from the store
// blob at start). Render's disk is ephemeral, so the store is the
// source of truth: every auth change is written back to it.
//
// If WhatsApp logs a number out (session invalid), the session is
// deleted from the store — keeping a dead session would retry
// forever. That number can simply pair again on Telegram.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startSession } = require('../bot/core');
const store = require('./sessionStore');

const POLL_MS = 2 * 60 * 1000; // re-check the store every 2 minutes

const sessions = new Map(); // number -> { handle, authDir, updatedAt }
let pollTimer = null;
let started = false;

function sessionTempDir(number) {
  return path.join(os.tmpdir(), `gentill-session-${number}`);
}

async function persistSession(number, authDir) {
  // Serialise the whole auth dir and save it. Never logs the blob.
  const blob = store.serializeAuthDir(authDir);
  await store.saveSession(number, blob);
}

async function startSessionByNumber(number) {
  if (sessions.has(number)) return sessions.get(number).handle; // already running
  const row = await store.getSession(number);
  if (!row) {
    console.log(`[runner] no stored session for ${number} — skipping`);
    return null;
  }
  const authDir = sessionTempDir(number);
  // Restore the auth files from the store blob into a fresh temp dir.
  try { fs.rmSync(authDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  store.restoreAuthDir(row.authBlob, authDir);

  const handle = await startSession(number, authDir, {
    onCredsChanged: async (num, dir) => { await persistSession(num, dir); },
    onLoggedOut: async (num) => {
      console.log(`[runner] ${num} was logged out on WhatsApp — removing its session so it can pair again`);
      await stopSession(num, { keepStore: false });
    },
  });
  sessions.set(number, { handle, authDir, updatedAt: row.updatedAt });
  console.log(`[runner] session started for ${number} (total live: ${sessions.size})`);
  return handle;
}

async function stopSession(number, { keepStore = true } = {}) {
  const entry = sessions.get(number);
  if (entry) {
    try { await entry.handle.stop(); } catch (_) { /* ignore */ }
    sessions.delete(number);
    try { fs.rmSync(entry.authDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    console.log(`[runner] session stopped for ${number} (total live: ${sessions.size})`);
  }
  if (!keepStore) {
    try { await store.deleteSession(number); } catch (e) {
      console.log(`[runner] could not delete stored session for ${number}:`, e.message);
    }
  }
}

async function pollStore() {
  try {
    const rows = await store.listSessions();
    for (const row of rows) {
      if (!sessions.has(row.number)) {
        console.log(`[runner] new stored session found for ${row.number} — starting it`);
        try { await startSessionByNumber(row.number); } catch (e) {
          console.log(`[runner] failed to start session for ${row.number}:`, e.message);
        }
      }
    }
    // Sessions deleted from the store while running (e.g. logged out
    // elsewhere) are stopped too.
    for (const number of [...sessions.keys()]) {
      if (!rows.some((r) => r.number === number)) {
        console.log(`[runner] stored session for ${number} is gone — stopping it`);
        await stopSession(number, { keepStore: true });
      }
    }
  } catch (e) {
    console.log('[runner] poll of session store failed:', e.message);
  }
}

async function start() {
  if (started) return;
  started = true;
  const rows = await store.listSessions();
  console.log(`[runner] ${rows.length} saved session(s) found in the store`);
  for (const row of rows) {
    try { await startSessionByNumber(row.number); } catch (e) {
      console.log(`[runner] failed to start session for ${row.number}:`, e.message);
    }
  }
  pollTimer = setInterval(pollStore, POLL_MS);
  console.log(`[runner] running — re-checking the store every ${POLL_MS / 1000}s for new numbers`);
}

async function stop() {
  if (pollTimer) clearInterval(pollTimer);
  for (const number of [...sessions.keys()]) {
    await stopSession(number, { keepStore: true });
  }
  started = false;
}

function status() {
  // Numbers + states only. Never includes any credential or blob.
  return [...sessions.entries()].map(([number, entry]) => ({
    number,
    state: entry.handle.state,
    updatedAt: entry.updatedAt,
  }));
}

module.exports = { start, stop, startSession: startSessionByNumber, stopSession, status, pollStore };
