// Media commands: .sticker, .toimg, .mediainfo
// .sticker on a photo makes a normal sticker; .sticker (or
// .soundsticker) on a video makes a talking/sound sticker —
// animated WebP + the video's original audio (see lib/soundSticker).
// For longer videos the bot cuts the best (most active/loudest)
// part by itself and tells the person it is making the sticker.
// Sticker conversion uses sharp when installed (JPEG/PNG -> webp 512px).
// If sharp is missing, webp images still work and other photos are
// attempted directly — any failure is answered with a friendly error,
// never a crash.
const { downloadMediaMessage } = require('@whiskeysockets/baileys');
const soundSticker = require('../lib/soundSticker');

// The bot cuts the best part itself, so longer videos are welcome;
// these guards just keep downloads/conversion sane on Render.
const MAX_VIDEO_SECONDS = 120;
const MAX_VIDEO_BYTES = 32 * 1024 * 1024;

function getSharp() {
  try { return require('sharp'); } catch (_) { return null; }
}

function detectFormat(buf) {
  if (!buf || buf.length < 12) return 'unknown';
  if (buf[0] === 0xFF && buf[1] === 0xD8) return 'jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'png';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'webp';
  if (buf.slice(0, 4).toString() === 'GIF8') return 'gif';
  return 'unknown';
}

// Dimensions without sharp: PNG and JPEG headers only. WebP needs sharp.
function headerDimensions(buf) {
  try {
    if (detectFormat(buf) === 'png' && buf.length >= 24) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (detectFormat(buf) === 'jpeg') {
      let off = 2;
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xFF) break;
        const marker = buf[off + 1];
        const len = buf.readUInt16BE(off + 2);
        if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
          return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
        }
        off += 2 + len;
      }
    }
  } catch (_) { /* ignore */ }
  return null;
}

async function imageDimensions(buf) {
  const sharp = getSharp();
  if (sharp) {
    try {
      const meta = await sharp(buf).metadata();
      if (meta.width && meta.height) return { width: meta.width, height: meta.height };
    } catch (_) { /* fall through to header parsing */ }
  }
  return headerDimensions(buf);
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

// The quoted message, if the command replies to one.
// Returns { content, stanzaId, participant, type } or null.
function getQuoted(msg) {
  const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
  if (!ctxInfo || !ctxInfo.quotedMessage) return null;
  const content = ctxInfo.quotedMessage;
  const type = Object.keys(content)[0] || '';
  return { content, stanzaId: ctxInfo.stanzaId, participant: ctxInfo.participant, type };
}

// The message itself, if it carries media (e.g. a photo sent with the
// command as its caption). Returns { content, type } or null.
function getOwnMedia(msg) {
  const m = msg.message || {};
  const type = Object.keys(m).find(k => /Message$/.test(k) && (k === 'imageMessage' || k === 'videoMessage' || k === 'audioMessage' || k === 'documentMessage' || k === 'stickerMessage'));
  if (!type) return null;
  return { content: { [type]: m[type] }, stanzaId: msg.key.id, participant: msg.key.participant || msg.key.remoteJid, type };
}

async function downloadQuoted(sock, msg, quoted) {
  const fake = {
    key: { remoteJid: msg.key.remoteJid, id: quoted.stanzaId, fromMe: false, participant: quoted.participant },
    message: quoted.content
  };
  return downloadMediaMessage(fake, 'buffer', {});
}

module.exports = [
  {
    command: ['sticker', 'soundsticker'],
    description: 'Reply to a photo for a sticker, or a video for a talking sticker',
    category: 'Media',
    // deps is only for local tests; production uses the real ones.
    async run(sock, msg, args, ctx, deps = {}) {
      const download = deps.download || downloadQuoted;
      const convert = deps.convert || soundSticker.convertVideoToSoundSticker;
      const sendSound = deps.sendSound || soundSticker.sendSoundSticker;
      const jid = msg.key.remoteJid;
      const quoted = getQuoted(msg) || getOwnMedia(msg);
      if (!quoted || (quoted.type !== 'imageMessage' && quoted.type !== 'videoMessage')) {
        await sock.sendMessage(jid, {
          text: `🖼️ *Make a sticker*\n\nReply to a photo with *${ctx.prefix}sticker* and I will turn it into a sticker.\nReply to a video with *${ctx.prefix}sticker* and I will make a talking sticker with the video's sound — I cut the best part myself 🔊`
        }, { quoted: msg });
        return;
      }
      if (quoted.type === 'videoMessage') {
        const video = quoted.content.videoMessage || {};
        if (video.seconds && video.seconds > MAX_VIDEO_SECONDS) {
          await sock.sendMessage(jid, {
            text: `❌ That video is too long for a talking sticker. Send one of ${MAX_VIDEO_SECONDS} seconds or less — I will cut the best part myself 🔊`
          }, { quoted: msg });
          return;
        }
        try {
          // Let the person know straight away; conversion takes a bit.
          await sock.sendMessage(jid, {
            text: '⏳ Making your talking sticker — cutting the best part...'
          }, { quoted: msg });
          const buf = await download(sock, msg, quoted);
          if (buf.length > MAX_VIDEO_BYTES) {
            await sock.sendMessage(jid, {
              text: '❌ That video is too big for a talking sticker. Try a shorter/smaller video.'
            }, { quoted: msg });
            return;
          }
          const { webp, audio, seconds } = await convert(buf, { seconds: video.seconds });
          await sendSound(sock, jid, { webp, audio, seconds, quoted: msg });
        } catch (e) {
          console.log('⚠️ .sticker (video) failed:', e.message);
          const text = e.code === 'NO_AUDIO'
            ? '❌ That video has no sound, so I cannot make a talking sticker from it. Try a video with sound 🔊'
            : e.code === 'TOO_BIG'
              ? '❌ That video is too big/heavy for a talking sticker. Try a shorter video.'
              : '❌ Sorry, I could not make a talking sticker from that video. Try a different video.';
          await sock.sendMessage(jid, { text }, { quoted: msg });
        }
        return;
      }
      try {
        const buf = await download(sock, msg, quoted);
        const sharp = getSharp();
        if (sharp) {
          const webp = await sharp(buf).resize(512, 512, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
          await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
          return;
        }
        if (detectFormat(buf) === 'webp') {
          await sock.sendMessage(jid, { sticker: buf }, { quoted: msg });
          return;
        }
        // No converter installed: try sending it as-is (works for webp only).
        await sock.sendMessage(jid, { sticker: buf }, { quoted: msg });
      } catch (e) {
        console.log('⚠️ .sticker failed:', e.message);
        await sock.sendMessage(jid, { text: '❌ Sorry, I could not turn that photo into a sticker. Try a different photo.' }, { quoted: msg });
      }
    }
  },
  {
    command: ['toimg'],
    description: 'Reply to a sticker to turn it back into a photo',
    category: 'Media',
    async run(sock, msg, args, ctx) {
      const jid = msg.key.remoteJid;
      const quoted = getQuoted(msg) || getOwnMedia(msg);
      if (!quoted || quoted.type !== 'stickerMessage') {
        await sock.sendMessage(jid, {
          text: `🖼️ *Sticker to photo*\n\nReply to a sticker with *${ctx.prefix}toimg* and I will send it back as a photo.`
        }, { quoted: msg });
        return;
      }
      try {
        const buf = await downloadQuoted(sock, msg, quoted);
        const sharp = getSharp();
        if (sharp) {
          const jpeg = await sharp(buf).jpeg().toBuffer();
          await sock.sendMessage(jid, { image: jpeg, caption: '🖼️ Here is your sticker as a photo.' }, { quoted: msg });
          return;
        }
        await sock.sendMessage(jid, { image: buf, caption: '🖼️ Here is your sticker as a photo.' }, { quoted: msg });
      } catch (e) {
        console.log('⚠️ .toimg failed:', e.message);
        await sock.sendMessage(jid, { text: '❌ Sorry, I could not turn that sticker back into a photo.' }, { quoted: msg });
      }
    }
  },
  {
    command: ['mediainfo'],
    description: 'Reply to media to see its type, size and dimensions',
    category: 'Media',
    async run(sock, msg, args, ctx) {
      const jid = msg.key.remoteJid;
      const quoted = getQuoted(msg) || getOwnMedia(msg);
      if (!quoted) {
        await sock.sendMessage(jid, {
          text: `ℹ️ *Media info*\n\nReply to a photo, video or voice note with *${ctx.prefix}mediainfo* and I will tell you its type, size and dimensions.`
        }, { quoted: msg });
        return;
      }
      try {
        const media = quoted.content[quoted.type] || {};
        const buf = await downloadQuoted(sock, msg, quoted);
        const kind = quoted.type.replace('Message', '');
        const mimetype = media.mimetype || detectFormat(buf);
        const lines = [
          `ℹ️ *Media info*`,
          ``,
          `📄 Type: ${kind}`,
          `🧩 Format: ${mimetype}`,
          `📦 Size: ${formatBytes(buf.length)}`
        ];
        if (kind === 'image' || kind === 'sticker') {
          const dims = await imageDimensions(buf);
          if (dims) lines.push(`📐 Dimensions: ${dims.width} x ${dims.height}`);
        }
        if ((kind === 'video' || kind === 'audio') && media.seconds) {
          lines.push(`⏱ Duration: ${media.seconds}s`);
        }
        if (kind === 'audio' && media.ptt) lines.push(`🎙 Voice note: yes`);
        if (media.caption) lines.push(`💬 Caption: ${String(media.caption).slice(0, 100)}`);
        await sock.sendMessage(jid, { text: lines.join('\n') }, { quoted: msg });
      } catch (e) {
        console.log('⚠️ .mediainfo failed:', e.message);
        await sock.sendMessage(jid, { text: '❌ Sorry, I could not read that media. Try again with a photo, video or voice note.' }, { quoted: msg });
      }
    }
  }
];
