// GENTILL multi-session — PostgreSQL session store.
//
// One row per linked WhatsApp number. The Baileys auth state for a number
// is a whole auth directory (creds.json + signal key files). It is stored
// as ONE blob: a JSON object mapping filename -> base64 file contents.
// That blob is encrypted with AES-256-GCM when SESSION_ENCRYPTION_KEY is
// set, and plain base64 otherwise (a warning is logged in that case).
//
// A session credential must NEVER be logged, and must never be written to
// a file in the repo, a public GitHub repo, or chat. The blob only ever
// travels between this store and the in-memory Baileys socket.
//
// API:
//   initStore()                  — create the table if missing
//   saveSession(number, blob)    — upsert one session
//   getSession(number)           — { number, authBlob, updatedAt } | null
//   listSessions()               — all rows (numbers + blobs + updatedAt)
//   deleteSession(number)        — remove one session
//   serializeAuthDir(dir)        — auth dir -> blob string
//   restoreAuthDir(blob, dir)    — blob string -> auth dir on disk
//   encryptionEnabled()          — true when SESSION_ENCRYPTION_KEY is set
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Render PostgreSQL requires SSL.
  ssl: { rejectUnauthorized: false },
  max: 5,
});

pool.on('error', (err) => {
  console.error('[store] pg pool error:', err && err.message ? err.message : err);
});

// ---------- Encryption (AES-256-GCM, key from env) ----------
const ENC_KEY_RAW = process.env.SESSION_ENCRYPTION_KEY || '';
// Derive a fixed 32-byte key from whatever string was provided.
const ENC_KEY = ENC_KEY_RAW ? crypto.createHash('sha256').update(ENC_KEY_RAW).digest() : null;

function encryptionEnabled() {
  return !!ENC_KEY;
}

function encryptBlob(plainJson) {
  if (!ENC_KEY) return JSON.stringify({ enc: false, data: Buffer.from(plainJson, 'utf8').toString('base64') });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(plainJson, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    enc: true,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: ciphertext.toString('base64'),
  });
}

function decryptBlob(blob) {
  const parsed = JSON.parse(blob);
  if (!parsed.enc) return Buffer.from(parsed.data, 'base64').toString('utf8');
  if (!ENC_KEY) throw new Error('session blob is encrypted but SESSION_ENCRYPTION_KEY is not set');
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    ENC_KEY,
    Buffer.from(parsed.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(parsed.data, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

// ---------- Auth dir <-> blob ----------
// The blob payload is { files: { "creds.json": "<base64>", ... } }.
// Only the file list and contents are stored — never a path, and the
// values are base64 so the JSON is safe to store as text.
function serializeAuthDir(dir) {
  const files = {};
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (!fs.statSync(full).isFile()) continue;
    files[name] = fs.readFileSync(full).toString('base64');
  }
  return encryptBlob(JSON.stringify({ files }));
}

function restoreAuthDir(blob, dir) {
  const { files } = JSON.parse(decryptBlob(blob));
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, b64] of Object.entries(files || {})) {
    // Guard against path traversal in stored filenames.
    const safe = path.basename(name);
    fs.writeFileSync(path.join(dir, safe), Buffer.from(b64, 'base64'));
  }
}

// ---------- Table ----------
async function initStore() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS whatsapp_sessions (
      number TEXT PRIMARY KEY,
      auth_blob TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await initNumberModes();
  console.log('[store] whatsapp_sessions table ready. Encryption:', encryptionEnabled() ? 'AES-256-GCM' : 'BASE64 ONLY (set SESSION_ENCRYPTION_KEY to encrypt)');
  if (!encryptionEnabled()) {
    console.warn('[store] WARNING: sessions are stored base64-encoded, NOT encrypted. Set SESSION_ENCRYPTION_KEY on Render to encrypt them.');
  }
}

// ---------- Per-number public/private mode ----------
// Junior's rule: the bot is public by default, but the person who
// linked a number can put their own number on private (.mode), so
// only they can use it. One row per number; no row means "use the
// default". A bad/unknown value is treated as "no row" — the caller
// falls back to the default mode instead of breaking.
async function initNumberModes() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS number_modes (
      number TEXT PRIMARY KEY,
      mode TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

function normaliseMode(mode) {
  const m = String(mode || '').trim().toLowerCase();
  return m === 'public' || m === 'private' ? m : null;
}

// Returns 'public' | 'private' | null (null = no saved mode, or the
// store could not be read — the caller falls back to the default).
async function getNumberMode(number) {
  try {
    const { rows } = await pool.query(
      'SELECT mode FROM number_modes WHERE number = $1',
      [String(number || '').replace(/[^0-9]/g, '')]
    );
    if (!rows.length) return null;
    return normaliseMode(rows[0].mode);
  } catch (e) {
    console.error('[store] could not read number mode:', e && e.message ? e.message : e);
    return null;
  }
}

// Save one number's mode. Never throws: if the store cannot be
// reached, the mode still works until the next restart (the session
// keeps it in memory) and the failure is logged.
async function setNumberMode(number, mode) {
  const m = normaliseMode(mode);
  if (!m) return;
  try {
    await pool.query(
      `INSERT INTO number_modes (number, mode, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (number) DO UPDATE SET mode = EXCLUDED.mode, updated_at = now()`,
      [String(number || '').replace(/[^0-9]/g, ''), m]
    );
  } catch (e) {
    console.error('[store] could not save number mode:', e && e.message ? e.message : e);
  }
}

async function saveSession(number, authBlob) {
  await pool.query(
    `INSERT INTO whatsapp_sessions (number, auth_blob, updated_at)
     VALUES ($1, $2, now())
     ON CONFLICT (number) DO UPDATE SET auth_blob = EXCLUDED.auth_blob, updated_at = now()`,
    [number, authBlob]
  );
}

async function getSession(number) {
  const { rows } = await pool.query(
    'SELECT number, auth_blob, updated_at FROM whatsapp_sessions WHERE number = $1',
    [number]
  );
  if (!rows.length) return null;
  return { number: rows[0].number, authBlob: rows[0].auth_blob, updatedAt: rows[0].updated_at };
}

async function listSessions() {
  const { rows } = await pool.query(
    'SELECT number, auth_blob, updated_at FROM whatsapp_sessions ORDER BY created_at ASC'
  );
  return rows.map((r) => ({ number: r.number, authBlob: r.auth_blob, updatedAt: r.updated_at }));
}

async function deleteSession(number) {
  await pool.query('DELETE FROM whatsapp_sessions WHERE number = $1', [number]);
}

module.exports = {
  initStore,
  saveSession,
  getSession,
  listSessions,
  deleteSession,
  getNumberMode,
  setNumberMode,
  serializeAuthDir,
  restoreAuthDir,
  encryptionEnabled,
};
