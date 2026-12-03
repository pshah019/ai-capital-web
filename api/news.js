// Live news feed for the Work in Progress tab.
// Pulls free public RSS feeds (FinancialJuice, investingLive, CNBC) on the server,
// stores every new headline in Supabase (table news_items) so the feed keeps 1-2 days of
// history even though each RSS feed only shows its latest 25-100 items, and serves the
// stored window to the page.
//
// GET /api/news                -> last 48h (max 7 days via ?hours=)
// GET /api/news?q=fed%20cut     -> search everything stored (7 days)
// GET /api/news?since=<ms>     -> only items stored after that time (for polling)
// GET /api/news?refresh=1      -> force a source pull (still rate limited); used by the
//                                 Supabase pg_cron job every 5 minutes so the archive keeps
//                                 filling while nobody has the page open.
// Source pulls happen at most once every MIN_GAP_MS, whatever the traffic.

import { storageReady, sb } from './_sb.js';

const MIN_GAP_MS = 45_000;
// Visitors only trigger a pull when the background refresh (pg_cron ?refresh=1) is this far behind.
// Pulls are the expensive part (every feed is downloaded and filtered even when nothing is new), so
// they mostly come from the scheduled refresh instead of from visitor traffic.
const VISITOR_GAP_MS = 3 * 60_000;
const SLOW_GAP_MS = 4 * 60_000; // slow feeds (FinancialJuice) at most every 4 minutes, whatever triggers the pull
const UA = 'Mozilla/5.0 (compatible; AIInsightsNews/1.0; +https://ai-capital-web.vercel.app)';
const FEEDS = [
  // FinancialJuice rate-limits frequent polling (HTTP 429); its feed holds ~100 headlines, so it is pulled
  // at most every SLOW_GAP_MS (tracked in news_meta 'fj_pull'), on whichever pull comes due first.
  { src: 'FJ',   url: 'https://www.financialjuice.com/feed.ashx?xy=rss', slow: true },
  { src: 'IL',   url: 'https://investinglive.com/feed' },
  { src: 'IL',   url: 'https://investinglive.com/feed/news' },
  { src: 'IL',   url: 'https://investinglive.com/feed/centralbank' },
  { src: 'IL',   url: 'https://investinglive.com/feed/stocks' },
  { src: 'IL',   url: 'https://investinglive.com/feed/commodities' },
  { src: 'IL',   url: 'https://investinglive.com/feed/forex' },
  { src: 'IL',   url: 'https://investinglive.com/feed/crypto' },
  { src: 'CNBC', url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html' }, // top news
  { src: 'CNBC', url: 'https://www.cnbc.com/id/15839069/device/rss/rss.html' },  // markets
  { src: 'CNBC', url: 'https://www.cnbc.com/id/20910258/device/rss/rss.html' },  // economy
  { src: 'CNBC', url: 'https://www.cnbc.com/id/10000664/device/rss/rss.html' },  // finance
  { src: 'CNBC', url: 'https://www.cnbc.com/id/19854910/device/rss/rss.html' },  // technology
  { src: 'CNBC', url: 'https://www.cnbc.com/id/15839135/device/rss/rss.html' },  // earnings
  // Press-release wires (English only; each feed shows its latest ~20 releases)
  { src: 'PRN',  url: 'https://www.prnewswire.com/rss/news-releases-list.rss' },
  { src: 'PRN',  url: 'https://www.prnewswire.com/rss/financial-services-latest-news/financial-services-latest-news-list.rss' },
  { src: 'PRN',  url: 'https://www.prnewswire.com/rss/business-technology-latest-news/business-technology-latest-news-list.rss' },
  { src: 'PRN',  url: 'https://www.prnewswire.com/rss/energy-latest-news/energy-latest-news-list.rss' },
  { src: 'PRN',  url: 'https://www.prnewswire.com/rss/general-business-latest-news/general-business-latest-news-list.rss' },
  // GlobeNewswire's RSS answers HTTP 403 to Vercel's servers (works in a browser), so it is not pulled.
  ...[
    'G1QFDERJXkJeGFNTXA==', // banking
    'G1QFDERJXkJaF1tXVA==', // asset management
    'G1QFDERJXkJaF1tQVQ==', // business
    'G1QFDERJXkJeGVpSVQ==', // data management
    'G1QFDERJXkJeGVpSVA==', // hardware
    'G1QFDERJXkJeGVpVXQ==', // internet
    'G1QFDERJXkJeGVpSWw==', // consumer electronics
    'G1QFDERJXkJeGFNSVQ==', // oil/gas
    'G1QFDERJXkJeGFNVXQ==', // utilities
    'G1QFDERJXkJeGFNSXQ==', // alternative energy
    'G1QFDERJXkJeGFNSWg==', // nuclear
    'G1QFDERJXkJeEFpTXA==', // manufacturing
    'G1QFDERJXkJeGFNYXQ==', // mining/minerals
  ].map(c => ({ src: 'BW', url: 'https://feed.businesswire.com/rss/home/?rss=' + c })),
];
const KEEP_DAYS = 7;
// Write-only-new (cuts database disk activity ~95%): each source keeps a watermark (newest headline time
// already stored, news_meta 'wm_<SRC>'); a pull only sends headlines newer than watermark - WM_GRACE_MS.
// SEEN remembers ids this warm server instance already sent, so repeats are skipped even inside the grace window.
const WM_GRACE_MS = 60 * 60_000;
const SEEN = new Set();
const PRUNE_EVERY_MS = 24 * 3600_000; // delete headlines older than KEEP_DAYS once a day

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}
const tag = (xml, t) => { const m = xml.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, 'i')); return m ? m[1] : ''; };

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

function parse(xml, src) {
  const out = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const it = m[0];
    let title = decode(tag(it, 'title')).replace(/^FinancialJuice:\s*/i, '');
    if (!title) continue;
    const link = decode(tag(it, 'link')) || '';
    // English only (wires publish translations too)
    const lang = decode(tag(it, 'dc:language')).toLowerCase();
    if (lang && !lang.startsWith('en')) continue;
    const bwLang = src === 'BW' && link.match(/\/news\/home\/\d+\/([a-zA-Z-]+)\//);
    if (bwLang && bwLang[1].toLowerCase() !== 'en') continue;
    const guid = decode(tag(it, 'guid')) || link || title;
    const t = Date.parse(decode(tag(it, 'pubDate'))) || Date.now();
    const snip = src === 'FJ' ? '' : decode(tag(it, 'description')).replace(/^.{0,140}?(\/PRNewswire\/|\(GLOBE NEWSWIRE\)|--\(BUSINESS WIRE\)--)\s*-*\s*/i, '').slice(0, 220);
    const hot = /^(breaking|urgent|alert)\b|\bbreaking\b:/i.test(title);
    out.push({ id: src + ':' + hash(guid), src, title: title.slice(0, 400), link: link.slice(0, 600), published_at: new Date(Math.min(t, Date.now() + 60_000)).toISOString(), snip, hot });
  }
  return out;
}

async function getFeed(f) {
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 5000); // a slow feed can't keep the function (and its memory bill) running
  try {
    const r = await fetch(f.url, { headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml, text/xml, */*' }, signal: ctl.signal });
    if (!r.ok) return { src: f.src, url: f.url, err: 'HTTP ' + r.status, items: [] };
    const items = parse(await r.text(), f.src);
    return { src: f.src, url: f.url, items, err: items.length ? null : 'no items' };
  } catch (e) { return { src: f.src, url: f.url, err: String(e.name === 'AbortError' ? 'timeout' : e.message || e), items: [] }; }
  finally { clearTimeout(to); }
}

async function pullAll(includeSlow = true) {
  const res = await Promise.all(FEEDS.filter(f => includeSlow || !f.slow).map(getFeed));
  const seen = new Set(), items = [];
  for (const r of res) for (const it of r.items) if (!seen.has(it.id)) { seen.add(it.id); items.push(it); }
  return { items, status: res.map(r => ({ src: r.src, n: r.items.length, err: r.err })) };
}

const toClient = r => ({ id: r.id, src: r.src, title: r.title, link: r.link, t: Date.parse(r.published_at), f: Date.parse(r.fetched_at || r.published_at), hot: !!r.hot, snip: r.snip || '' });

// Economic-calendar schedule for the cheat sheet: Forex Factory's free public weekly export
// (current week only; rolls over on Sunday). Cached in memory + at Vercel's edge for an hour.
let CAL = { t: 0, data: null };
async function calendar(res) {
  res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=7200');
  if (CAL.data && Date.now() - CAL.t < 3600_000) return res.status(200).json({ ok: true, events: CAL.data, cached: true });
  try {
    const r = await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json', { headers: { 'User-Agent': UA } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const raw = await r.json();
    const keep = new Set(['USD', 'EUR', 'GBP', 'JPY', 'CNY']);
    CAL = { t: Date.now(), data: raw.filter(e => keep.has(e.country) && e.title)
      .map(e => ({ title: e.title, c: e.country, t: Date.parse(e.date), imp: e.impact, f: e.forecast || '', p: e.previous || '' })) };
    return res.status(200).json({ ok: true, events: CAL.data });
  } catch (e) {
    if (CAL.data) return res.status(200).json({ ok: true, events: CAL.data, stale: true });
    return res.status(200).json({ ok: false, error: String(e.message || e) });
  }
}

export default async function handler(req, res) {
  const q = req.query || {};
  if (q.cal) return calendar(res);
  res.setHeader('Cache-Control', 'no-store');
  const now = Date.now();
  const hours = Math.min(KEEP_DAYS * 24, Math.max(1, +q.hours || 48));

  // No database configured: serve whatever the feeds have right now.
  if (!storageReady()) {
    res.setHeader('Cache-Control', 'public, s-maxage=45, stale-while-revalidate=120');
    const { items, status } = await pullAll();
    items.sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
    return res.status(200).json({ ok: true, stored: false, now, items: items.map(toClient), status });
  }

  try {
    // 1) Pull sources if the last pull is older than MIN_GAP_MS.
    let pulled = null;
    const WM_KEYS = [...new Set(FEEDS.map(f => 'wm_' + f.src))];
    const meta = await sb('news_meta?select=k,at&k=in.(last_pull,fj_pull,prune,' + WM_KEYS.join(',') + ')');
    const mt = k => { const r = (meta || []).find(x => x.k === k); return r ? Date.parse(r.at) : 0; };
    const last = mt('last_pull');
    const slowDue = now - mt('fj_pull') > SLOW_GAP_MS;  // FinancialJuice keeps its own clock
    if ((q.refresh && now - last > 20_000) || now - last > VISITOR_GAP_MS) {
      // claim the slot first so parallel requests don't all pull
      await sb('news_meta?on_conflict=k', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ k: 'last_pull', at: new Date(now).toISOString() }) });
      if (slowDue) await sb('news_meta?on_conflict=k', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ k: 'fj_pull', at: new Date(now).toISOString() }) });
      const { items, status } = await pullAll(slowDue);
      // only headlines the database can't already have
      const fresh = items.filter(it => {
        if (SEEN.has(it.id)) return false;
        const w = mt('wm_' + it.src);
        return !w || Date.parse(it.published_at) > w - WM_GRACE_MS;
      });
      for (let i = 0; i < fresh.length; i += 400) {
        await sb('news_items?on_conflict=id', { method: 'POST', timeout: 8000, headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify(fresh.slice(i, i + 400)) });
      }
      fresh.forEach(it => SEEN.add(it.id));
      if (SEEN.size > 6000) { const keep = [...SEEN].slice(-3000); SEEN.clear(); keep.forEach(id => SEEN.add(id)); }
      // advance each source's watermark to its newest stored headline
      const wm = {};
      items.forEach(it => { const t = Date.parse(it.published_at); if (!wm[it.src] || t > wm[it.src]) wm[it.src] = t; });
      const wmRows = Object.entries(wm).filter(([s, t]) => t > mt('wm_' + s)).map(([s, t]) => ({ k: 'wm_' + s, at: new Date(t).toISOString() }));
      if (wmRows.length) await sb('news_meta?on_conflict=k', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(wmRows) });
      pulled = { sent: fresh.length, skipped: items.length - fresh.length, feeds: status };
      // prune anything older than KEEP_DAYS, once a day
      if (now - mt('prune') > PRUNE_EVERY_MS) {
        await sb('news_meta?on_conflict=k', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ k: 'prune', at: new Date(now).toISOString() }) });
        await sb(`news_items?published_at=lt.${new Date(now - KEEP_DAYS * 86400_000).toISOString()}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      }
    }

    if (q.refresh && q.limit === '1') return res.status(200).json({ ok: true, pulled });

    // 2a) Search the whole stored week: ?q=words (all words must match title or summary)
    if (q.q) {
      const words = [];
      String(q.q).replace(/"([^"]+)"|(\S+)/g, (m, a, b) => { const w = (a || b).replace(/[,()"*\\%]/g, ' ').trim(); if (w.length >= 2) words.push(w); });
      if (!words.length) return res.status(200).json({ ok: true, stored: true, now, items: [] });
      const cond = words.slice(0, 6).map(w => `or(title.ilike."*${w}*",snip.ilike."*${w}*")`).join(',');
      const rows = await sb(`news_items?select=id,src,title,link,published_at,fetched_at,hot,snip&published_at=gt.${new Date(now - KEEP_DAYS * 86400_000).toISOString()}&and=(${encodeURIComponent(cond)})&order=published_at.desc&limit=500`);
      return res.status(200).json({ ok: true, stored: true, now, search: true, items: (rows || []).map(toClient) });
    }

    // 2b) Read the stored window.
    const since = +q.since || 0;
    const filt = since
      ? `fetched_at=gt.${new Date(since - 2000).toISOString()}`
      : `published_at=gt.${new Date(now - hours * 3600_000).toISOString()}`;
    const rows = await sb(`news_items?select=id,src,title,link,published_at,fetched_at,hot,snip&${filt}&order=published_at.desc&limit=3000`);
    // the full 48h window is the same for everyone: share one database read per ~30s across visitors
    // ...and polls (?since=, rounded to 30s by the page) are shared too: the first visitor's answer is cached
    // at Vercel's edge for ~20s and served to everyone else without starting this function.
    res.setHeader('Cache-Control', since ? 'public, s-maxage=20, stale-while-revalidate=40' : 'public, s-maxage=30, stale-while-revalidate=60');
    return res.status(200).json({ ok: true, stored: true, now, hours, items: (rows || []).map(toClient), pulled });
  } catch (e) {
    // Database problem: fall back to a live pull so the pane still shows news.
    try {
      res.setHeader('Cache-Control', 'public, s-maxage=45, stale-while-revalidate=120');
      const { items, status } = await pullAll();
      items.sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
      return res.status(200).json({ ok: true, stored: false, now, items: items.map(toClient), status, dbError: String(e.message || e).slice(0, 200) });
    } catch (e2) {
      return res.status(200).json({ ok: false, error: String(e2.message || e2) });
    }
  }
}
