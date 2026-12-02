// Download commands: .tiktok .ig .fb .yt .audiomack .applemusic .mediafire .gdrive
// Plus auto-download: paste a media link in any chat and the bot
// downloads it automatically (see handleAutoDownload, wired in index.js),
// and the .autodl toggle to turn that on/off per chat.
// Only platforms with a free, no-key way to get a real link are supported.
// Anything else answers clearly that it is not supported — no fake links,
// no invented URLs, no API keys.
const groupToggles = require('../lib/groupToggles');
const { extractFirstUrl, detectPlatform, isActionableMediaUrl } = require('../lib/mediaLinks');
const antiprotect = require('./antiprotect'); // for isGroupAdmin (no cycle: antiprotect does not require this file)

const FETCH_TIMEOUT_MS = 15000;

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, options = {}) {
  try {
    const res = await fetchWithTimeout(url, options);
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    console.log('⚠️ Download fetch failed:', e.message);
    return null;
  }
}

function needUrl(sock, jid, msg, prefix, cmd, example) {
  return sock.sendMessage(jid, {
    text: `📥 *${cmd}*\n\nUsage: *${prefix}${cmd} <link>*\nExample: *${prefix}${cmd} ${example}*`
  }, { quoted: msg });
}

function unsupported(sock, jid, msg, platform, why) {
  return sock.sendMessage(jid, {
    text: `📥 *${platform} downloads are not supported*\n\n${why}`
  }, { quoted: msg });
}

// ---------------- Per-platform downloaders ----------------
// Each one does the real work; both the .command and the
// auto-downloader call these, so behaviour is identical either way.

async function downloadTikTok(sock, jid, msg, url) {
  const data = await fetchJson(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`);
  const info = data && data.code === 0 ? data.data : null;
  if (!info || !info.play) {
    await sock.sendMessage(jid, { text: '❌ Sorry, I could not download that TikTok video. The link may be wrong, or the video may be private.' }, { quoted: msg });
    return;
  }
  const caption = `🎵 *TikTok*\n${info.title ? `\n${String(info.title).slice(0, 200)}` : ''}${info.author && info.author.nickname ? `\n👤 ${info.author.nickname}` : ''}`;
  try {
    await sock.sendMessage(jid, { video: { url: info.play }, caption, mimetype: 'video/mp4' }, { quoted: msg });
  } catch (e) {
    console.log('⚠️ .tiktok send failed:', e.message);
    await sock.sendMessage(jid, { text: `🎵 *TikTok video*\n${caption}\n\nDirect link:\n${info.play}` }, { quoted: msg });
  }
}

async function downloadYouTube(sock, jid, msg, url) {
  const info = await fetchJson(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`);
  const title = info && info.title ? `🎬 *${info.title}*${info.author_name ? `\n👤 ${info.author_name}` : ''}\n\n` : '';
  await sock.sendMessage(jid, {
    text: `${title}📥 YouTube video downloads are not supported on this bot — they need the yt-dlp tool, which is not installed.\n\nWatch it here:\n${url}`
  }, { quoted: msg });
}

async function downloadAppleMusic(sock, jid, msg, url) {
  const m = url.match(/[?&]i=(\d+)/) || url.match(/\/id(\d+)/) || url.match(/\/album\/[^/]+\/(\d+)/);
  const trackId = m ? m[1] : null;
  if (!trackId) {
    await sock.sendMessage(jid, { text: '❌ I could not find a track ID in that Apple Music link. Send a track link (not just an album link).' }, { quoted: msg });
    return;
  }
  const data = await fetchJson(`https://itunes.apple.com/lookup?id=${trackId}`);
  const track = data && data.resultCount > 0 ? data.results[0] : null;
  if (!track) {
    await sock.sendMessage(jid, { text: '❌ Sorry, I could not find that Apple Music track. The link may be wrong.' }, { quoted: msg });
    return;
  }
  const lines = [
    `🎵 *${track.trackName || 'Apple Music track'}*`,
    track.artistName ? `👤 ${track.artistName}` : '',
    track.collectionName ? `💿 ${track.collectionName}` : '',
    '',
    track.previewUrl ? `▶️ 30-second preview:\n${track.previewUrl}` : 'No preview available for this track.',
    '',
    `🔗 Full track:\n${track.trackViewUrl || url}`
  ].filter(x => x !== '');
  await sock.sendMessage(jid, { text: lines.join('\n') }, { quoted: msg });
}

async function downloadMediaFire(sock, jid, msg, url) {
  // MediaFire's public API needs a login/session token (its get_info
  // endpoint answers "Quick Key is missing" without one), so the bot
  // cannot get a direct link from it. Try the file page itself for a
  // download link as a best effort.
  let direct = null;
  try {
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36' } });
    if (res && res.ok) {
      const html = await res.text();
      const m = html.match(/https:\/\/download\d+\.mediafire\.com\/[^\s"'\\]+/);
      if (m) direct = m[0];
    }
  } catch (e) { console.log('⚠️ .mediafire page fetch failed:', e.message); }
  if (direct) {
    await sock.sendMessage(jid, { text: `📥 *MediaFire direct link*\n\n${direct}` }, { quoted: msg });
    return;
  }
  await unsupported(sock, jid, msg, 'MediaFire',
    "MediaFire's public API needs a login/session token, so the bot cannot get a direct download link for it. Open the link in your browser to download the file.");
}

async function downloadGoogleDrive(sock, jid, msg, url) {
  const m = url.match(/\/file\/d\/([A-Za-z0-9_-]+)/) || url.match(/[?&]id=([A-Za-z0-9_-]+)/);
  const fileId = m ? m[1] : null;
  if (!fileId) {
    await sock.sendMessage(jid, { text: '❌ I could not find a file ID in that Google Drive link. Send a link like https://drive.google.com/file/d/FILE_ID/view' }, { quoted: msg });
    return;
  }
  const direct = `https://drive.google.com/uc?export=download&id=${fileId}`;
  // Check the file is actually public (a small ranged request, so the
  // bot does not download the whole file). A public file answers with
  // binary content; a private/missing file answers with an error page.
  let isPublic = true;
  try {
    const res = await fetchWithTimeout(direct, { headers: { Range: 'bytes=0-1023' } });
    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (type.includes('text/html')) {
      const html = await res.text();
      if (/you need access|does not exist|not found|permission/i.test(html)) isPublic = false;
    }
  } catch (e) {
    console.log('⚠️ .gdrive check failed:', e.message);
    // If the check itself fails, still give the link — it may work.
  }
  if (!isPublic) {
    await sock.sendMessage(jid, { text: '❌ That Google Drive file is not public. Ask the owner to share it as "Anyone with the link" first.' }, { quoted: msg });
    return;
  }
  await sock.sendMessage(jid, { text: `📥 *Google Drive direct link*\n\n${direct}\n\nTap the link to download the file. The file must be shared as "Anyone with the link".` }, { quoted: msg });
}

// ---------------- Auto-download ----------------
// Takes a URL, identifies the platform, and sends the downloaded media
// (or a clear message if that platform is not supported).
// Returns true if the URL was handled (caller should stop processing
// the message), false if it is not a media link or auto-download is
// off for this chat.
async function handleAutoDownload(sock, msg, url, ctx = {}) {
  const platform = detectPlatform(url);
  if (!platform) return false;
  const jid = msg.key.remoteJid;
  if (!groupToggles.isAutodlOn(jid)) return false;
  switch (platform) {
    case 'tiktok': await downloadTikTok(sock, jid, msg, url); break;
    case 'youtube': await downloadYouTube(sock, jid, msg, url); break;
    case 'applemusic': await downloadAppleMusic(sock, jid, msg, url); break;
    case 'mediafire': await downloadMediaFire(sock, jid, msg, url); break;
    case 'gdrive': await downloadGoogleDrive(sock, jid, msg, url); break;
    case 'instagram':
      await unsupported(sock, jid, msg, 'Instagram',
        'Instagram needs a login/session to download, and there is no free public way to do it. Open the link in the Instagram app instead.');
      break;
    case 'facebook':
      await unsupported(sock, jid, msg, 'Facebook',
        'Facebook needs a login to download, and there is no free public way to do it. Open the link in the Facebook app instead.');
      break;
    case 'audiomack':
      await unsupported(sock, jid, msg, 'Audiomack',
        "Audiomack's download API needs a key, and there is no free public way to download from it. Open the link in the Audiomack app instead.");
      break;
    default: return false;
  }
  return true;
}

function parseOnOff(arg) {
  const v = String(arg || '').toLowerCase();
  if (v === 'on' || v === 'enable' || v === '1' || v === 'yes') return true;
  if (v === 'off' || v === 'disable' || v === '0' || v === 'no') return false;
  return null;
}

const plugins = [
  {
    command: ['tiktok'],
    description: 'Download a TikTok video',
    category: 'Download',
    async run(sock, msg, args, ctx) {
      const jid = msg.key.remoteJid;
      const url = (args[0] || '').trim();
      if (!url || !/tiktok\.com/i.test(url)) {
        await needUrl(sock, jid, msg, ctx.prefix, 'tiktok', 'https://www.tiktok.com/@user/video/1234567890');
        return;
      }
      await downloadTikTok(sock, jid, msg, url);
    }
  },
  {
    command: ['ig', 'instagram'],
    description: 'Instagram download (not supported)',
    category: 'Download',
    async run(sock, msg, args, ctx) {
      await unsupported(sock, msg.key.remoteJid, msg, 'Instagram',
        'Instagram needs a login/session to download, and there is no free public way to do it. Open the link in the Instagram app instead.');
    }
  },
  {
    command: ['fb', 'facebook'],
    description: 'Facebook download (not supported)',
    category: 'Download',
    async run(sock, msg, args, ctx) {
      await unsupported(sock, msg.key.remoteJid, msg, 'Facebook',
        'Facebook needs a login to download, and there is no free public way to do it. Open the link in the Facebook app instead.');
    }
  },
  {
    command: ['yt', 'youtube'],
    description: 'YouTube video info (download not supported)',
    category: 'Download',
    async run(sock, msg, args, ctx) {
      const jid = msg.key.remoteJid;
      const url = (args[0] || '').trim();
      if (!url || !/(youtube\.com|youtu\.be)/i.test(url)) {
        await needUrl(sock, jid, msg, ctx.prefix, 'yt', 'https://www.youtube.com/watch?v=xxxxxxxxxxx');
        return;
      }
      await downloadYouTube(sock, jid, msg, url);
    }
  },
  {
    command: ['audiomack'],
    description: 'Audiomack download (not supported)',
    category: 'Download',
    async run(sock, msg, args, ctx) {
      await unsupported(sock, msg.key.remoteJid, msg, 'Audiomack',
        "Audiomack's download API needs a key, and there is no free public way to download from it. Open the link in the Audiomack app instead.");
    }
  },
  {
    command: ['applemusic'],
    description: 'Apple Music track preview (30 seconds)',
    category: 'Download',
    async run(sock, msg, args, ctx) {
      const jid = msg.key.remoteJid;
      const url = (args[0] || '').trim();
      if (!url || !/music\.apple\.com/i.test(url)) {
        await needUrl(sock, jid, msg, ctx.prefix, 'applemusic', 'https://music.apple.com/us/album/.../1234567890?i=1234567890');
        return;
      }
      await downloadAppleMusic(sock, jid, msg, url);
    }
  },
  {
    command: ['mediafire'],
    description: 'MediaFire direct download link',
    category: 'Download',
    async run(sock, msg, args, ctx) {
      const jid = msg.key.remoteJid;
      const url = (args[0] || '').trim();
      if (!url || !/mediafire\.com/i.test(url)) {
        await needUrl(sock, jid, msg, ctx.prefix, 'mediafire', 'https://www.mediafire.com/file/abc123/file.zip');
        return;
      }
      await downloadMediaFire(sock, jid, msg, url);
    }
  },
  {
    command: ['gdrive'],
    description: 'Google Drive direct download link',
    category: 'Download',
    async run(sock, msg, args, ctx) {
      const jid = msg.key.remoteJid;
      const url = (args[0] || '').trim();
      if (!url || !/drive\.google\.com/i.test(url)) {
        await needUrl(sock, jid, msg, ctx.prefix, 'gdrive', 'https://drive.google.com/file/d/FILE_ID/view');
        return;
      }
      await downloadGoogleDrive(sock, jid, msg, url);
    }
  },
  {
    command: ['autodl'],
    description: 'Auto-download pasted media links on/off',
    category: 'Download',
    async run(sock, msg, args, ctx) {
      const jid = msg.key.remoteJid;
      // In groups: group admins or the owner. In the inbox: owner only.
      if (ctx.isGroup) {
        const sender = msg.key.participant || msg.key.remoteJid;
        const allowed = ctx.isOwner || await antiprotect.isGroupAdmin(sock, jid, sender);
        if (!allowed) {
          await sock.sendMessage(jid, { text: '❌ Only group admins (or the owner) can change this.' }, { quoted: msg });
          return;
        }
      } else if (!ctx.isOwner) {
        await sock.sendMessage(jid, { text: '❌ Only the owner can change this.' }, { quoted: msg });
        return;
      }
      const want = parseOnOff(args[0]);
      if (want === true) {
        groupToggles.setToggle(jid, 'autodl', true);
        await sock.sendMessage(jid, { text: '📥 *Auto-download ON* ✅\n\nWhen anyone pastes a TikTok, Apple Music, Google Drive or other media link, I will download it automatically.' }, { quoted: msg });
        return;
      }
      if (want === false) {
        groupToggles.setToggle(jid, 'autodl', false);
        await sock.sendMessage(jid, { text: '📥 *Auto-download OFF* ❌\n\nPasted links will no longer download automatically. Use the download commands (like .tiktok) instead.' }, { quoted: msg });
        return;
      }
      const cur = groupToggles.isAutodlOn(jid);
      await sock.sendMessage(jid, {
        text: `📥 *Auto-download:* ${cur ? 'ON ✅' : 'OFF ❌'}\n\n• *${ctx.prefix}autodl on* — download pasted media links automatically\n• *${ctx.prefix}autodl off* — turn it off`
      }, { quoted: msg });
    }
  }
];

// Helpers for the main handler (index.js) and antiprotect.js.
// The plugin loader only iterates the array items, so these extra
// properties do not affect plugin loading.
plugins.handleAutoDownload = handleAutoDownload;
plugins.detectPlatform = detectPlatform;
plugins.extractFirstUrl = extractFirstUrl;
plugins.isActionableMediaUrl = isActionableMediaUrl;

module.exports = plugins;
