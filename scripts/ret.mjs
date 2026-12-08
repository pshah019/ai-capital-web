// Retirement Research price update. Runs Mon/Wed/Fri after the close from a GitHub Action.
// Inputs: ret-holdings.json (quarterly, from SEC N-PORT), f13.json (Big Money Research), ret-history.json (feed)
// Output: ret.json (+ ret-history.json). Prices from Yahoo Finance chart API. No Vercel functions involved.
import { readFile, writeFile } from 'node:fs/promises';

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; retirement-research/1.0)', Accept: 'application/json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const H = JSON.parse(await readFile('ret-holdings.json', 'utf8'));
let F13 = null; try { F13 = JSON.parse(await readFile('f13.json', 'utf8')); } catch {}
let HIST = []; try { HIST = JSON.parse(await readFile('ret-history.json', 'utf8')); } catch {}

const ETFS = { usStock: 'VTI', intlStock: 'VXUS', usBond: 'BND', intlBond: 'BNDX', tips: 'VTIP' };
// Popular index funds & ETFs people hold in 401(k)s and IRAs: real prices; sector mix from fund holdings
const FUNDS = [
  ['VOO', 'Vanguard S&P 500 ETF', 'Vanguard', 'sp'],
  ['SPY', 'SPDR S&P 500 ETF', 'State Street', 'sp'],
  ['IVV', 'iShares Core S&P 500 ETF', 'BlackRock', 'sp'],
  ['FXAIX', 'Fidelity 500 Index Fund', 'Fidelity', 'sp'],
  ['SWPPX', 'Schwab S&P 500 Index Fund', 'Schwab', 'sp'],
  ['VTI', 'Vanguard Total Stock Market ETF', 'Vanguard', 'tm'],
  ['ITOT', 'iShares Core S&P Total US Stock Market ETF', 'BlackRock', 'tm'],
  ['SCHB', 'Schwab US Broad Market ETF', 'Schwab', 'tm'],
  ['FSKAX', 'Fidelity Total Market Index Fund', 'Fidelity', 'tm'],
  ['QQQ', 'Invesco QQQ (Nasdaq-100)', 'Invesco', 'ndx'],
  ['VXUS', 'Vanguard Total International Stock ETF', 'Vanguard', 'intl'],
  ['BND', 'Vanguard Total Bond Market ETF', 'Vanguard', 'bond'],
];
const TECHSET = ['Technology', 'Semiconductors', 'Communications & Media'];
const EMOJI = { 'Technology': '💻', 'Semiconductors': '🔌', 'Financials': '🏦', 'Healthcare': '🩺', 'Consumer & Retail': '🛍️', 'Consumer Staples': '🛒', 'Communications & Media': '📺', 'Industrials': '🏭', 'Energy': '🛢️', 'Utilities': '💡', 'Real Estate': '🏠', 'Materials & Mining': '⛏️', 'Autos & EVs': '🚗', 'Aerospace & Defense': '✈️', 'Other': '📦' };

const NAMES = {};
async function chart(t) {
  const sym = t.replace('.', '-');
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1y&interval=1d`, { headers: UA, signal: AbortSignal.timeout(20000) });
      if (r.ok) {
        const j = await r.json(); const res = j.chart && j.chart.result && j.chart.result[0];
        if (!res || !res.timestamp) return null;
        NAMES[t] = res.meta.longName || res.meta.shortName || '';
        const q = res.indicators.quote[0]; const m = new Map();
        // dividend/distribution-adjusted closes, so fund payouts (big in December) don't look like losses
        const ac = res.indicators.adjclose && res.indicators.adjclose[0] && res.indicators.adjclose[0].adjclose;
        res.timestamp.forEach((ts, k) => { const c = ac && ac[k] != null ? ac[k] : q.close[k]; if (c != null) m.set(new Date((ts + (res.meta.gmtoffset || 0)) * 1000).toISOString().slice(0, 10), c); });
        // if the daily history hasn't caught up yet, add today's bar from the latest quote
        const mt = res.meta.regularMarketTime, mp = res.meta.regularMarketPrice;
        if (mt && mp != null) { const md = new Date((mt + (res.meta.gmtoffset || 0)) * 1000).toISOString().slice(0, 10); const lastKey = [...m.keys()].sort().at(-1); if (!lastKey || md > lastKey) m.set(md, mp); }
        return m;
      }
      if (r.status === 404) return null;
    } catch {}
    await sleep(1500 * (i + 1));
  }
  return null;
}

// ---- fetch prices (small concurrency)
const tickers = H.holdings.map(h => h[0]);
// target-date share classes: every Fidelity class, up to 4 classes per fund for other companies
const tdTick = f => (f.tickers || []).slice(0, f.fam === 'Fidelity' ? 20 : 4);
const TDT = H.targetDate.flatMap(tdTick);
const all = [...new Set([...tickers, ...Object.values(ETFS), 'VOO', ...FUNDS.map(f => f[0]), ...TDT])];
const px = {};
for (let i = 0; i < all.length; i += 4) {
  const batch = all.slice(i, i + 4);
  const res = await Promise.all(batch.map(chart));
  batch.forEach((t, k) => { if (res[k] && res[k].size > 20) px[t] = res[k]; });
  await sleep(250);
}
console.log('prices', Object.keys(px).length, 'of', all.length);
if (!px.VTI) throw new Error('no VTI prices');

// ---- key dates
// trading dates = days most series agree on (one feed missing today's bar can't shift the date)
const dcount = new Map(); const nSer = Object.keys(px).length;
for (const m of Object.values(px)) for (const d of m.keys()) dcount.set(d, (dcount.get(d) || 0) + 1);
const dates = [...dcount.entries()].filter(([, c]) => c >= nSer * 0.5).map(([d]) => d).sort();
const last = dates.at(-1);
const dow = d => new Date(d + 'T12:00:00Z').getUTCDay();
const mondayOf = d => { const x = new Date(d + 'T12:00:00Z'); const k = (x.getUTCDay() + 6) % 7; x.setUTCDate(x.getUTCDate() - k); return x.toISOString().slice(0, 10); };
const weekStart = [...dates].reverse().find(d => d < mondayOf(last)) || dates[0]; // last close of prior week
const prevDay = dates.at(-2);
const prevUpd = (HIST.filter(h => h.date < last).at(-1) || {}).date;
const sinceRef = prevUpd && dates.includes(prevUpd) ? prevUpd : prevDay;
const yearRef = [...dates].reverse().find(d => d.slice(0, 4) < last.slice(0, 4)) || dates[0];
// extra lookback periods: 1 month, 3 months, and the last 3 quarter-ends (other than Dec 31, which is YTD)
const fmtD = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const EXTRA = [];
if (dates.length > 22) EXTRA.push({ k: 'm1', label: '1 month', date: dates.at(-22) });
if (dates.length > 64) EXTRA.push({ k: 'm3', label: '3 months', date: dates.at(-64) });
{
  const qes = [];
  for (const y of [+last.slice(0, 4) - 1, +last.slice(0, 4)]) for (const md of ['03-31', '06-30', '09-30', '12-31']) qes.push(y + '-' + md);
  const refs = qes.map(q => [q, [...dates].reverse().find(d => d <= q)]).filter(([q, d]) => d && d > dates[0] && q < last && d !== yearRef);
  refs.slice(-3).reverse().forEach(([q, d], i) => {
    const mo = +q.slice(5, 7), qn = Math.ceil(mo / 3);
    EXTRA.push({ k: 'q' + i, label: 'Since ' + fmtD(q) + ' (Q' + qn + ' end)', date: d });
  });
}
const extraMoves = (L, at) => Object.fromEntries(EXTRA.map(e => [e.k, pct(L, at(e.date))]));
const isWrap = dow(last) === 5;

function closeOn(m, d) { if (m.has(d)) return m.get(d); let best = null; for (const [k, v] of m) if (k <= d) best = v; return best; }
const pct = (a, b) => (a != null && b) ? +((a / b - 1) * 100).toFixed(2) : null;

// ---- per-stock stats
const rows = [];
for (const [t, n, w, sec] of H.holdings) {
  const m = px[t]; if (!m) continue;
  const p = closeOn(m, last); if (p == null) continue;
  let pk = -Infinity, pkd = null; for (const [d, v] of m) if (v > pk) { pk = v; pkd = d; }
  rows.push({ t, n, w, sec, p: +p.toFixed(2), d1: pct(p, closeOn(m, prevDay)), wtd: pct(p, closeOn(m, weekStart)), since: pct(p, closeOn(m, sinceRef)), ytd: pct(p, closeOn(m, yearRef)), offPeak: pct(p, pk), peakDate: pkd, ...extraMoves(p, d => closeOn(m, d)) });
}

// ---- weighted indexes (fixed current fund weights; an approximation)
function indexSeries(list) {
  const tw = list.reduce((a, r) => a + r.w, 0); if (!tw) return null;
  const base = {}; list.forEach(r => base[r.t] = closeOn(px[r.t], dates[0]) || [...px[r.t].values()][0]);
  return dates.map(d => {
    let s = 0, ww = 0;
    for (const r of list) { const c = closeOn(px[r.t], d); if (c != null && base[r.t]) { s += r.w * c / base[r.t]; ww += r.w; } }
    return ww ? s / ww : null;
  });
}
function stats(series) {
  const at = d => series[dates.indexOf(d)];
  const L = series.at(-1); let pk = -Infinity, pkd = null;
  series.forEach((v, i) => { if (v != null && v > pk) { pk = v; pkd = dates[i]; } });
  return { d1: pct(L, at(prevDay)), wtd: pct(L, at(weekStart)), since: pct(L, at(sinceRef)), ytd: pct(L, at(yearRef)), offPeak: pct(L, pk), peakDate: pkd, ...extraMoves(L, at), spark: series.slice(-66).map(v => v == null ? null : +v.toFixed(4)) };
}
// fund-level numbers use the real Vanguard S&P 500 ETF (VOO) price; sector numbers are weight-based estimates
const fundS = px.VOO ? stats(dates.map(d => closeOn(px.VOO, d))) : stats(indexSeries(rows));
const shareMap = Object.fromEntries(H.sectorShare);
const sectors = [];
for (const sec of [...new Set(rows.map(r => r.sec))]) {
  const list = rows.filter(r => r.sec === sec); const s = indexSeries(list); if (!s) continue;
  const st = stats(s);
  const byW = [...list].filter(r => r.wtd != null).sort((a, b) => b.wtd - a.wtd);
  sectors.push({ sec, emoji: EMOJI[sec] || '📦', share: +(shareMap[sec] || 0).toFixed(2), n: list.length, ...st, best: byW.slice(0, 3).map(r => [r.t, r.wtd]), worst: byW.slice(-3).reverse().map(r => [r.t, r.wtd]), top: [...list].sort((a, b) => b.w - a.w).slice(0, 6).map(r => [r.t, +r.w.toFixed(2), r.wtd, Object.fromEntries(['d1', 'wtd', 'since', 'ytd', 'offPeak', ...EXTRA.map(x => x.k)].map(k => [k, r[k]]))]) });
}
sectors.sort((a, b) => b.share - a.share);

// ---- Big Money Research cross-link
const bm = {};
if (F13) {
  for (const key of ['crowdBuys', 'crowdSells', 'newCrowd', 'exitCrowd', 'tugOfWar', 'divergence', 'mag7Stocks']) for (const a of (F13[key] || [])) {
    if (!bm[a.t]) bm[a.t] = { ab: a.ab, as: a.as, net: a.net, nNew: (a.newBy || []).length, nExit: (a.exitBy || []).length, buyers: (a.buyers || []).slice(0, 4).map(e => e[0]), sellers: (a.sellers || []).slice(0, 4).map(e => e[0]) };
  }
  if (bm.GOOG && !bm.GOOGL) bm.GOOGL = bm.GOOG;
}
const r70 = rows.slice(0, 70).map(r => ({ ...r, w: +r.w.toFixed(2), bm: bm[r.t] || null }));
const byWtd = r70.filter(r => r.wtd != null).sort((a, b) => b.wtd - a.wtd);
const gainers = byWtd.slice(0, 10), losers = byWtd.slice(-10).reverse();
const dip = r70.filter(r => r.offPeak != null && r.offPeak <= -15 && r.bm).sort((a, b) => a.offPeak - b.offPeak).slice(0, 12)
  .map(r => ({ t: r.t, n: r.n, offPeak: r.offPeak, w: r.w, ab: r.bm.ab, as: r.bm.as, net: r.bm.net, buyers: r.bm.buyers, sellers: r.bm.sellers }));

// ---- target-date funds
const etfStats = {};
for (const [k, t] of Object.entries(ETFS)) if (px[t]) { const s = dates.map(d => closeOn(px[t], d)); etfStats[k] = s; }
const tmShare = (H.totalMarket && H.totalMarket.sectorShare) || H.sectorShare;
const spShare = H.sectorShare;
const techOf = sh => +sh.filter(([k]) => TECHSET.includes(k)).reduce((a, [, v]) => a + v, 0).toFixed(1);
// real stats for one ticker; mutual funds post their price in the evening, so use the fund's own latest posted day
function ownStats(t) {
  if (!px[t]) return null;
  const own = [...px[t].keys()].sort();
  let fl = own.at(-1);
  if (fl === last && own.length > 1 && px[t].get(fl) === px[t].get(own.at(-2))) fl = own.at(-2);
  const ds = dates.filter(d => d <= fl);
  const ser = ds.map(d => closeOn(px[t], d));
  const at = d => closeOn(px[t], d);
  const L = at(fl); let pk = -Infinity, pkd = null; ser.forEach((v, i) => { if (v != null && v > pk) { pk = v; pkd = ds[i]; } });
  const pd = ds.at(-2);
  return { asOf: fl, p: +L.toFixed(2), d1: pct(L, at(pd)), wtd: pct(L, at(weekStart)), since: pct(L, at(sinceRef < fl ? sinceRef : pd)), ytd: pct(L, at(yearRef)), offPeak: pct(L, pk), peakDate: pkd, ...extraMoves(L, at) };
}
const funds = FUNDS.map(([t, name, co, kind]) => {
  const st = ownStats(t); if (!st) return null;
  const fl = st.asOf, L = st.p;
  const mix = kind === 'sp' ? spShare : kind === 'tm' ? tmShare : null;
  return { t, name, co, kind, asOf: fl, p: +L.toFixed(2), d1: st.d1, wtd: st.wtd, since: st.since, ytd: st.ytd, offPeak: st.offPeak, peakDate: st.peakDate, ...Object.fromEntries(EXTRA.map(x => [x.k, st[x.k]])), techPct: mix ? techOf(mix) : null, mix: mix ? mix.filter(x => x[1] >= 0.5) : null };
}).filter(Boolean);
const isRetail = n => !/Class|Premier|Advisor|K6|\bK\b|Institutional|Instl|Inst\b|Investor Shares? II|Admiral|Select|Trust/i.test(n);
const targetDate = H.targetDate.map(f => {
  const tot = Object.values(f.mix).reduce((a, b) => a + b, 0) || 100;
  const series = dates.map((d, i) => { let v = 0, ww = 0; for (const [k, s] of Object.entries(etfStats)) { const w = f.mix[k] || 0; if (w && s[i] != null && s[0]) { v += w * s[i] / s[0]; ww += w; } } return ww ? v / ww : null; });
  const st = stats(series);
  const look = tmShare.map(([k, v]) => [k, +(f.mix.usStock * v / 100).toFixed(1)]).filter(x => x[1] >= 0.3);
  look.push(['International stocks', +f.mix.intlStock.toFixed(1)], ['Bonds', +(f.mix.usBond + f.mix.intlBond + f.mix.tips).toFixed(1)], ['Cash & other', +f.mix.other.toFixed(1)]);
  const techPct = +(f.mix.usStock * techOf(tmShare) / 100).toFixed(1);
  const classes = tdTick(f).map(t => { const o = ownStats(t); return o ? { t, name: NAMES[t] || '', ...o } : null; }).filter(Boolean);
  const rep = classes.find(c => isRetail(c.name)) || classes[0];
  const real = rep ? Object.fromEntries(['d1', 'wtd', 'since', 'ytd', 'offPeak', 'peakDate', ...EXTRA.map(x => x.k)].map(k => [k, rep[k]])) : {};
  return { fam: f.fam || 'Vanguard', series: f.series || '', year: f.year, name: f.name, classes, realT: rep ? rep.t : null, est: { wtd: st.wtd, ytd: st.ytd, offPeak: st.offPeak }, mix: f.mix, look: look.filter(x => x[1] >= 0.3).sort((a, b) => b[1] - a[1]), techPct, stockPct: +(f.mix.usStock + f.mix.intlStock).toFixed(1), bondPct: +(f.mix.usBond + f.mix.intlBond + f.mix.tips).toFixed(1), d1: st.d1, wtd: st.wtd, since: st.since, ytd: st.ytd, offPeak: st.offPeak, peakDate: st.peakDate, ...Object.fromEntries(EXTRA.map(x => [x.k, st[x.k]])), ...real };
});

// ---- headline (rule-based)
const fmt = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1) + '%';
const mo = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' });
const big = sectors.filter(s => s.share >= 1.5 && s.wtd != null);
const imp = x => x.share * x.wtd; // what actually moved people's accounts
const worst = [...big].sort((a, b) => imp(a) - imp(b))[0], best = [...big].sort((a, b) => imp(b) - imp(a))[0];
const when = isWrap ? 'this week' : 'so far this week';
let headline, lead;
const plural = n => /s$/.test(n) && !/Media$/.test(n);
const leadSec = fundS.wtd < 0 ? worst : best;
const verbDn = isWrap ? (plural(leadSec.sec) ? 'fell' : 'fell') : (plural(leadSec.sec) ? 'are down' : 'is down');
const verbUp = isWrap ? 'rose' : (plural(leadSec.sec) ? 'are up' : 'is up');
if (leadSec.wtd < 0) headline = `${leadSec.emoji} ${leadSec.sec} ${verbDn} ${Math.abs(leadSec.wtd).toFixed(1)}% ${when}, the biggest drag on retirement portfolios`;
else headline = `${leadSec.emoji} ${leadSec.sec} ${verbUp} ${leadSec.wtd.toFixed(1)}% ${when}, the biggest boost to retirement portfolios`;
const other = leadSec === worst ? best : worst;
const sharp = [...big].sort((a, b) => a.wtd - b.wtd)[0];
lead = `A typical S&P 500 index fund is ${fundS.wtd >= 0 ? 'up' : 'down'} ${Math.abs(fundS.wtd).toFixed(1)}% ${when}` +
  (fundS.offPeak < -1 ? ` and sits ${Math.abs(fundS.offPeak).toFixed(1)}% below its ${mo(fundS.peakDate)} peak.` : ', near its high.') +
  ` ${other.emoji} ${other.sec} ${other.wtd >= 0 ? 'held up best' : 'was the other big drag'} at ${fmt(other.wtd)}.` +
  (sharp !== leadSec && sharp !== other && sharp.wtd < -3 ? ` The sharpest drop: ${sharp.emoji} ${sharp.sec}, ${fmt(sharp.wtd)}.` : '');
const per50k = Math.round(50000 * fundS.wtd / 100);

// ---- feed history
const kind = isWrap ? 'Week in review' : ({ 1: 'Monday update', 2: 'Tuesday update', 3: 'Wednesday update', 4: 'Thursday update' }[dow(last)] || 'Update');
const entry = { date: last, kind, wrap: isWrap, headline, lead, fund: { d1: fundS.d1, wtd: fundS.wtd, since: fundS.since }, best: [best.sec, best.emoji, best.wtd], worst: [worst.sec, worst.emoji, worst.wtd], top: gainers[0] ? [gainers[0].t, gainers[0].wtd] : null, bottom: losers[0] ? [losers[0].t, losers[0].wtd] : null };
HIST = HIST.filter(h => h.date !== last); HIST.push(entry); HIST = HIST.slice(-40);

const out = {
  updated: new Date().toISOString(), asOf: last, isWrap, kind, weekStart, sinceRef, prevDay, periods: EXTRA,
  headline, lead, per50k,
  fund: { name: H.fund.name, ...fundS }, holdingsAsOf: H.asOf, top10: H.top10,
  top10List: rows.slice(0, 10).map(r => [r.t, +r.w.toFixed(2)]),
  sectors, r70, gainers, losers, dip, targetDate, funds,
  totalMarket: H.totalMarket ? { top10: H.totalMarket.top10, topList: Object.entries(H.totalMarket.topList.reduce((a, [k, v]) => (a[k] = +((a[k] || 0) + v).toFixed(2), a), {})), techPct: techOf(tmShare) } : null, spTechPct: techOf(spShare),
  f13: F13 ? { Q: F13.Q, P: F13.P } : null,
  feed: [...HIST].reverse().slice(0, 15),
};
await writeFile('ret.json', JSON.stringify(out) + '\n');
await writeFile('ret-history.json', JSON.stringify(HIST) + '\n');
console.log('done', headline);
