// Shared media-link helpers for auto-download and anti-link.
// Single source of truth for which URLs are media links, so the
// anti-link check and the auto-downloader always agree.
const URL_RE = /(https?:\/\/[^\s]+|www\.[^\s]+)/i;

function cleanUrl(raw) {
  let url = String(raw || '').trim();
  // Strip trailing punctuation people often type after a link in chat.
  url = url.replace(/[.,;:!?)\]"']+$/, '');
  // Give scheme-less www. links one so they can be fetched.
  if (/^www\./i.test(url)) url = 'https://' + url;
  return url;
}

function extractFirstUrl(text) {
  const m = String(text || '').match(URL_RE);
  return m ? cleanUrl(m[0]) : null;
}

// Returns the platform key for a URL, or null if it is not a media link
// the bot knows about.
function detectPlatform(url) {
  const u = String(url || '').toLowerCase();
  if (/(tiktok\.com|vt\.tiktok\.com|vm\.tiktok\.com)/.test(u)) return 'tiktok';
  if (/instagram\.com/.test(u)) return 'instagram';
  if (/(facebook\.com|fb\.watch|fb\.com)/.test(u)) return 'facebook';
  if (/(youtube\.com|youtu\.be)/.test(u)) return 'youtube';
  if (/audiomack\.com/.test(u)) return 'audiomack';
  if (/music\.apple\.com/.test(u)) return 'applemusic';
  if (/mediafire\.com/.test(u)) return 'mediafire';
  if (/drive\.google\.com/.test(u)) return 'gdrive';
  return null;
}

// Platforms the bot can actually do something with (download the media,
// or give a real link / info). Instagram, Facebook and Audiomack are
// recognised but not actionable — the bot cannot download from them.
const ACTIONABLE_PLATFORMS = new Set(['tiktok', 'youtube', 'applemusic', 'mediafire', 'gdrive']);

function isActionableMediaUrl(url) {
  const p = detectPlatform(url);
  return p !== null && ACTIONABLE_PLATFORMS.has(p);
}

module.exports = { extractFirstUrl, detectPlatform, isActionableMediaUrl, ACTIONABLE_PLATFORMS };
