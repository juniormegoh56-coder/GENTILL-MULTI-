// Sound stickers ("talking stickers") for GENTILL.
//
// WhatsApp sound stickers are two encrypted media files linked in one
// protobuf message: Message.audioStickerMessage (field 134, a
// FutureProofMessage) wrapping a stickerMessage whose fields 24
// (premium), 25 (emojis) and 26 (audioMessage) carry the sound.
// Baileys 7.0.0 does not define field 134, so this module installs a
// small encode-only hook on proto.Message.encode: when a sticker
// message has a pending audio attachment registered, it is written
// in the audioStickerMessage envelope; every other message encodes
// exactly as before. No node_modules files are modified, nothing is
// fetched from the network here, and receiving sound stickers is
// untouched (Baileys just passes them through as unknown fields).
//
// Conversion uses ffmpeg: video -> animated WebP 512x512 + Ogg/Opus
// mono audio (the video's original sound). For videos longer than
// the sticker limit, the audio is analysed for loudness/activity
// and the most active window (the "best part") is cut instead of
// always taking the first seconds. On Render there is no system
// ffmpeg guarantee, so ffmpeg-static is a dependency; a system
// ffmpeg (or $FFMPEG_PATH) is preferred when present.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_STICKER_SECONDS = 10; // trim longer videos to this
const MAX_WEBP_BYTES = 950 * 1024;
const MAX_AUDIO_BYTES = 950 * 1024;

function resolveFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    const p = require('ffmpeg-static');
    if (p && fs.existsSync(p)) return p;
  } catch (_) { /* fall through to PATH */ }
  return 'ffmpeg';
}

function runFfmpeg(args, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    execFile(resolveFfmpeg(), args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, encoding: 'buffer' }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = String(stderr || '').slice(-2000);
        reject(err);
      } else resolve({ stdout, stderr: String(stderr || '') });
    });
  });
}

const PCM_RATE = 8000; // analysis only; plenty for loudness

// Pick the most active/loudest window of `windowSeconds` in mono
// s16le PCM. Returns start offset in seconds. Pure function so it
// can be unit-tested without ffmpeg.
function pickBestWindow(pcm, windowSeconds, sampleRate = PCM_RATE) {
  const totalSamples = Math.floor(pcm.length / 2);
  const duration = totalSamples / sampleRate;
  if (!totalSamples || duration <= windowSeconds) return 0;
  const hop = Math.floor(sampleRate / 2); // 0.5s steps
  const win = Math.floor(windowSeconds * sampleRate);
  // Prefix sums of squared samples for O(1) window energy.
  const prefix = new Float64Array(totalSamples + 1);
  for (let i = 0; i < totalSamples; i++) {
    const s = pcm.readInt16LE(i * 2) / 32768;
    prefix[i + 1] = prefix[i] + s * s;
  }
  let bestStart = 0;
  let bestEnergy = -1;
  for (let start = 0; start + win <= totalSamples; start += hop) {
    const energy = prefix[start + win] - prefix[start];
    if (energy > bestEnergy) { bestEnergy = energy; bestStart = start; }
  }
  // Also consider the final possible window (end-aligned).
  const lastStart = totalSamples - win;
  const lastEnergy = prefix[totalSamples] - prefix[lastStart];
  if (lastEnergy > bestEnergy) bestStart = lastStart;
  return Math.round((bestStart / sampleRate) * 10) / 10;
}

// Duration in seconds from ffmpeg's probe output, or null.
async function probeDuration(inPath) {
  try {
    await runFfmpeg(['-i', inPath], 30000);
    return null;
  } catch (e) {
    const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(e.stderr || '');
    if (!m) return null;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
}

// Convert a video buffer into { webp, audio, seconds, start } for a
// sound sticker. Videos longer than MAX_STICKER_SECONDS are cut to
// their most active/loudest window ("best part"); shorter videos
// are used whole. Throws with err.code 'NO_AUDIO' when the video
// has no audio track, 'TOO_BIG' when the animated WebP cannot be
// squeezed under WhatsApp's size ceiling.
async function convertVideoToSoundSticker(videoBuf, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gentill-soundsticker-'));
  const inPath = path.join(dir, 'in.mp4');
  const webpPath = path.join(dir, 'sticker.webp');
  const audioPath = path.join(dir, 'audio.ogg');
  try {
    fs.writeFileSync(inPath, videoBuf);

    // Decode audio to raw PCM for best-part analysis. This also
    // fails fast (and clearly) when there is no sound.
    let pcm;
    try {
      const out = await runFfmpeg([
        '-y', '-i', inPath,
        '-vn', '-ac', '1', '-ar', String(PCM_RATE), '-f', 's16le', '-',
      ]);
      pcm = out.stdout;
    } catch (e) {
      if (/does not contain any stream|matches no streams|Output file.*does not contain/i.test(e.stderr || '')) {
        const err = new Error('Video has no audio track');
        err.code = 'NO_AUDIO';
        throw err;
      }
      throw e;
    }
    if (!pcm || pcm.length < 2) {
      const err = new Error('Video has no audio track');
      err.code = 'NO_AUDIO';
      throw err;
    }

    const probed = await probeDuration(inPath);
    const audioSeconds = pcm.length / 2 / PCM_RATE;
    const duration = probed || opts.seconds || audioSeconds;
    const seconds = Math.max(1, Math.min(MAX_STICKER_SECONDS, Math.round(Math.min(duration, audioSeconds)) || 1));
    let start = 0;
    if (duration > seconds) {
      try { start = pickBestWindow(pcm, seconds); } catch (_) { start = 0; }
      // Never run past the end of the audio.
      start = Math.max(0, Math.min(start, Math.max(0, audioSeconds - seconds)));
    }

    await runFfmpeg([
      '-y', '-ss', String(start), '-i', inPath, '-t', String(seconds),
      '-vn', '-c:a', 'libopus', '-b:a', '32k', '-ac', '1', '-ar', '48000',
      audioPath,
    ]);
    const audio = fs.readFileSync(audioPath);
    if (!audio.length || audio.length > MAX_AUDIO_BYTES) {
      const err = new Error('Audio too large for a sound sticker');
      err.code = 'TOO_BIG';
      throw err;
    }

    // Animated WebP, square 512, whole frame kept (padded, not cut).
    // Retry smaller if it comes out over WhatsApp's ceiling.
    let webp = null;
    for (const [fps, quality] of [[12, 60], [10, 45], [8, 30]]) {
      await runFfmpeg([
        '-y', '-ss', String(start), '-i', inPath, '-t', String(seconds),
        '-vf', `fps=${fps},scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
        '-c:v', 'libwebp_anim', '-loop', '0', '-q:v', String(quality),
        '-an', webpPath,
      ]);
      webp = fs.readFileSync(webpPath);
      if (webp.length <= MAX_WEBP_BYTES) break;
      webp = null;
    }
    if (!webp) {
      const err = new Error('Animated sticker too large');
      err.code = 'TOO_BIG';
      throw err;
    }
    return { webp, audio, seconds, start };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
}

// ---- Protobuf encode hook (field 134) ----
const INSTALLED = Symbol.for('gentill.soundSticker.installed');
const pending = new WeakMap(); // stickerMessage object -> { audioBytes, emojis }

function installSoundStickerCodec(proto) {
  if (!proto || !proto.Message) throw new Error('Baileys proto.Message required');
  if (proto.Message[INSTALLED]) return proto;
  // If a future Baileys supports it natively, leave encode alone;
  // sendSoundSticker then sets the fields directly.
  const native = Object.prototype.hasOwnProperty.call(proto.Message.prototype || {}, 'audioStickerMessage');
  if (!native) {
    const origEncode = proto.Message.encode;
    proto.Message.encode = function encodeWithSoundSticker(m, w) {
      const attachment = m && m.stickerMessage ? pending.get(m.stickerMessage) : null;
      if (!attachment) return origEncode.call(this, m, w);
      const rest = {};
      for (const k of Object.keys(m)) {
        if (k !== 'stickerMessage' && k !== 'audioStickerMessage') rest[k] = m[k];
      }
      const writer = origEncode.call(this, rest, w);
      writer.uint32((134 << 3) | 2).fork(); // audioStickerMessage
      writer.uint32((1 << 3) | 2).fork(); // FutureProofMessage.message
      writer.uint32((26 << 3) | 2).fork(); // stickerMessage
      proto.Message.StickerMessage.encode(m.stickerMessage, writer);
      writer.uint32((24 << 3) | 0).uint32(0); // premium
      if (attachment.emojis) writer.uint32((25 << 3) | 2).string(attachment.emojis);
      writer.uint32((26 << 3) | 2).bytes(attachment.audioBytes); // audioMessage
      writer.ldelim();
      writer.ldelim();
      writer.ldelim();
      return writer;
    };
  }
  Object.defineProperty(proto.Message, INSTALLED, { value: true, enumerable: false });
  return proto;
}

// Send an animated WebP + Ogg/Opus pair as a native WhatsApp sound
// sticker. `quoted` is the message being replied to (optional).
async function sendSoundSticker(sock, jid, { webp, audio, seconds, quoted } = {}) {
  if (!sock || typeof sock.relayMessage !== 'function' || typeof sock.waUploadToServer !== 'function') {
    throw new Error('Connected Baileys socket required');
  }
  const { proto, generateWAMessage, prepareWAMessageMedia } = require('@whiskeysockets/baileys');
  installSoundStickerCodec(proto);
  const userJid = sock.authState?.creds?.me?.id || sock.user?.id;
  if (!userJid) throw new Error('Socket has no authenticated user');

  const audioPrepared = await prepareWAMessageMedia(
    { audio, mimetype: 'audio/ogg; codecs=opus', ptt: false, seconds },
    { upload: sock.waUploadToServer, logger: sock.logger, jid }
  );
  const audioBytes = proto.Message.AudioMessage.encode(audioPrepared.audioMessage).finish();

  const fullMsg = await generateWAMessage(
    jid,
    { sticker: webp, width: 512, height: 512, isAnimated: true, mimetype: 'image/webp' },
    { userJid, upload: sock.waUploadToServer, logger: sock.logger, quoted }
  );
  if (!fullMsg.message || !fullMsg.message.stickerMessage) {
    throw new Error('Could not build sticker message');
  }
  fullMsg.message.stickerMessage.stickerSentTs = Date.now();

  const native = Object.prototype.hasOwnProperty.call(proto.Message.prototype || {}, 'audioStickerMessage');
  if (native) {
    fullMsg.message = {
      audioStickerMessage: {
        message: {
          stickerMessage: {
            ...fullMsg.message.stickerMessage,
            premium: 0,
            emojis: '🔊',
            audioMessage: audioPrepared.audioMessage,
          },
        },
      },
    };
  } else {
    pending.set(fullMsg.message.stickerMessage, { audioBytes, emojis: '🔊' });
  }
  try {
    await sock.relayMessage(jid, fullMsg.message, { messageId: fullMsg.key.id });
  } finally {
    pending.delete(fullMsg.message.stickerMessage);
  }
  return fullMsg;
}

module.exports = {
  convertVideoToSoundSticker,
  sendSoundSticker,
  installSoundStickerCodec,
  pickBestWindow,
  MAX_STICKER_SECONDS,
  _pending: pending,
};
