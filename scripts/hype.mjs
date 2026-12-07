// Hype Check data refresh. Runs 3x/day from a GitHub Action and writes
// hype.json (+ hype-history.json) to the repo root. No Vercel functions involved.
import { readFile, writeFile } from 'node:fs/promises';

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; hype-check/1.0)', Accept: 'application/json' };
const ETF_RE = /\b(ETF|Trust|Fund|SPDR|ProShares|Direxion|iShares|Invesco|Vanguard|Index)\b/i;
const MAX = 30;

async function getJSON(url, tries = 2) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) });
      if (r.ok) return await r.json();
      console.log('HTTP', r.status, url);
    } catch (e) { console.log('ERR', url, e.message); }
    await new Promise(r => setTimeout(r, 1500));
  }
  return null;
}

// 1) Reddit mentions (top 2 pages of all-stocks)
const reddit = [];
for (const pg of [1, 2]) {
  const j = await getJSON(`https://apewisdom.io/api/v1.0/filter/all-stocks/page/${pg}`);
  if (j && Array.isArray(j.results)) reddit.push(...j.results);
}

// 2) StockTwits trending (optional; tolerate failure)
const stw = {};
const sj = await getJSON('https://api.stocktwits.com/api/2/trending/symbols.json');
if (sj && Array.isArray(sj.symbols)) {
  sj.symbols.forEach((s, i) => {
    if (s.instrument_class && !/Stock|Equity/i.test(s.instrument_class)) return;
    stw[s.symbol] = { rank: (s.trends && s.trends.all) || i + 1, score: s.trending_score ?? null, wl: s.watchlist_count ?? null, title: s.title };
  });
}

// 3) Build universe: Reddit names (non-ETF) + StockTwits-only trending stocks
const map = new Map();
for (const r of reddit) {
  if (!r.ticker || ETF_RE.test(r.name || '') || r.ticker.includes('.')) continue;
  if (map.size >= MAX) break;
  map.set(r.ticker, {
    t: r.ticker, n: (r.name || r.ticker).replace(/&amp;/g, '&'),
    m: +r.mentions || 0, m24: +r.mentions_24h_ago || 0, up: +r.upvotes || 0,
    r: +r.rank || null, r24: +r.rank_24h_ago || null,
  });
}
for (const [t, s] of Object.entries(stw)) {
  if (map.has(t) || map.size >= MAX + 8) continue;
  map.set(t, { t, n: s.title || t, m: 0, m24: 0, up: 0, r: null, r24: null });
}
for (const [t, s] of Object.entries(stw)) if (map.has(t)) Object.assign(map.get(t), { st: s.rank, wl: s.wl });

// 4) Prices: 3 months of daily bars per ticker
async function bars(t) {
  const j = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(t)}?range=3mo&interval=1d`);
  const res = j && j.chart && j.chart.result && j.chart.result[0];
  if (!res) return null;
  const q = res.indicators.quote[0];
  const c = q.close.map((v, i) => [v, q.volume[i]]).filter(x => x[0] != null);
  if (c.length < 5) return null;
  const close = c.map(x => x[0]), vol = c.map(x => x[1] || 0);
  const p = res.meta.regularMarketPrice ?? close.at(-1);
  const pct = n => close.length > n ? +((p / close.at(-1 - n) - 1) * 100).toFixed(1) : null;
  const hi = Math.max(...close, p);
  const avg = vol.slice(0, -1).reduce((a, b) => a + b, 0) / Math.max(1, vol.length - 1);
  return {
    p: +p.toFixed(p < 10 ? 3 : 2), d1: pct(1), d5: pct(5), d30: pct(21),
    offHi: +((p / hi - 1) * 100).toFixed(1),
    vx: avg ? +(vol.at(-1) / avg).toFixed(1) : null, av: Math.round(avg),
    spark: close.slice(-30).map(v => +v.toFixed(2)),
  };
}
for (const it of map.values()) {
  const b = await bars(it.t);
  if (b) Object.assign(it, b);
  await new Promise(r => setTimeout(r, 300));
}

// 5) Hype score (0-100) — rule-based, no AI
const items = [...map.values()].filter(x => x.p != null);
const maxM = Math.max(1, ...items.map(x => x.m));
for (const x of items) {
  const vol = x.m ? Math.log10(x.m + 1) / Math.log10(maxM + 1) : 0;       // how loud
  // how fast — damped so tiny bases (1 -> 30 mentions) don't look like explosions
  const grow = x.m ? Math.max(-1, Math.min(3, (x.m - x.m24) / Math.max(x.m24, 20))) : 0;
  const stw = x.st ? Math.max(0, 1 - (x.st - 1) / 30) : 0;
  const vx = x.vx ? Math.min(1, Math.max(0, (x.vx - 1) / 3)) : 0;
  x.hs = Math.round(Math.max(0, Math.min(100, vol * 45 + (grow + 1) / 4 * 25 + stw * 15 + vx * 15)));
  x.chg = x.m24 ? Math.round((x.m - x.m24) / x.m24 * 100) : null;
}
items.sort((a, b) => b.hs - a.hs);

const now = new Date().toISOString();
await writeFile('hype.json', JSON.stringify({ updated: now, items }) + '\n');

// 6) History (for future "what happened after hype" stats): keep ~120 days
let hist = [];
try { hist = JSON.parse(await readFile('hype-history.json', 'utf8')); } catch {}
hist.push({ at: now, s: items.slice(0, 25).map(x => [x.t, x.hs, x.m, x.p]) });
const cutoff = Date.now() - 120 * 864e5;
hist = hist.filter(h => Date.parse(h.at) > cutoff);
await writeFile('hype-history.json', JSON.stringify(hist) + '\n');

console.log(`reddit ${reddit.length}, stocktwits ${Object.keys(stw).length}, items ${items.length}`);
if (!items.length) process.exit(1);
