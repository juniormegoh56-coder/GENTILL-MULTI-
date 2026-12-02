// Search commands: .search / .google — web search via DuckDuckGo Lite
// (free, no API key). Returns the top few results with links.
const FETCH_TIMEOUT_MS = 10000;

function decodeEntities(s) {
  return String(s || '')
    .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCharCode(parseInt(n, 10)); } catch (_) { return ''; } });
}

function stripTags(s) {
  return decodeEntities(String(s || '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

async function duckduckgoLite(query) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(
      `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`,
      {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9'
        }
      }
    );
    if (!res.ok) return null;
    const html = await res.text();
    // Result links look like:
    // <a rel="nofollow" href="//duckduckgo.com/l/?uddg=<url-encoded>&rut=..." class='result-link'>Title</a>
    // followed later by <td class='result-snippet'>snippet</td>
    const links = [];
    const linkRe = /<a\s[^>]*href="\/\/duckduckgo\.com\/l\/\?uddg=([^"&]+)[^>]*class='result-link'>([^<]+)<\/a>/g;
    let m;
    while ((m = linkRe.exec(html)) !== null && links.length < 5) {
      let url = '';
      try { url = decodeURIComponent(m[1]); } catch (_) { url = m[1]; }
      links.push({ url, title: stripTags(m[2]) });
    }
    const snippets = [];
    const snipRe = /<td class='result-snippet'>([\s\S]*?)<\/td>/g;
    while ((m = snipRe.exec(html)) !== null && snippets.length < 5) {
      snippets.push(stripTags(m[1]).slice(0, 140));
    }
    return links.map((l, i) => ({ ...l, snippet: snippets[i] || '' }));
  } catch (e) {
    console.log('⚠️ Search failed:', e.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function runSearch(sock, msg, args, ctx) {
  const q = args.join(' ').trim();
  const jid = msg.key.remoteJid;
  if (!q) {
    await sock.sendMessage(jid, {
      text: `🔎 *Search*\n\nUsage: *${ctx.prefix}search <what you want to find>*\nExample: *${ctx.prefix}search who won the World Cup?*`
    }, { quoted: msg });
    return;
  }
  const results = await duckduckgoLite(q);
  if (!results || results.length === 0) {
    await sock.sendMessage(jid, { text: '🔎 Sorry, search is unavailable right now. Please try again later.' }, { quoted: msg });
    return;
  }
  const lines = results.map((r, i) => {
    const head = `${i + 1}. *${r.title || r.url}*`;
    const snip = r.snippet ? `\n${r.snippet}` : '';
    return `${head}\n${r.url}${snip}`;
  });
  await sock.sendMessage(jid, {
    text: `🔎 *Search results for "${q}"*\n\n${lines.join('\n\n')}`
  }, { quoted: msg });
}

module.exports = [
  {
    command: ['search', 'google'],
    description: 'Search the web',
    category: 'Search',
    async run(sock, msg, args, ctx) {
      await runSearch(sock, msg, args, ctx);
    }
  }
];
