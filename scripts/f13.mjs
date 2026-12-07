// 13F "Big Money Moves" builder. Runs quarterly from a GitHub Action.
// Pulls the last two 13F-HR filings for each tracked firm from SEC EDGAR,
// compares holdings, maps CUSIPs to tickers (OpenFIGI) and sectors (SEC SIC),
// and writes f13.json for the site. No Vercel functions involved.
import { writeFile } from 'node:fs/promises';

const UA = { 'User-Agent': 'Ricky-AI-builder-hub research pshah019@users.noreply.github.com', 'Accept-Encoding': 'gzip, deflate' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// [name, group, [ciks...]]  group: passive | asset | bank | hedge | mag7 | tech
const FIRMS = [
  ['Vanguard', 'passive', [2100121, 2100119]],
  ['BlackRock', 'passive', [2012383]],
  ['State Street', 'passive', [93751]],
  ['Geode Capital', 'passive', [1214717]],
  ['Northern Trust', 'passive', [73124]],
  ['Fidelity (FMR)', 'asset', [315066]],
  ['Capital World Investors', 'asset', [1422849]],
  ['T. Rowe Price', 'asset', [80255]],
  ['Wellington Management', 'asset', [902219]],
  ['Invesco', 'asset', [914208]],
  ['Dimensional Fund Advisors', 'asset', [354204]],
  ['Norges Bank (Norway fund)', 'asset', [1374170]],
  ['JPMorgan Chase', 'bank', [19617]],
  ['Morgan Stanley', 'bank', [895421]],
  ['Goldman Sachs', 'bank', [886982]],
  ['Bank of America', 'bank', [70858]],
  ['Wells Fargo', 'bank', [72971]],
  ['Citigroup', 'bank', [831001]],
  ['UBS', 'bank', [1610520]],
  ['Royal Bank of Canada', 'bank', [1000275]],
  ['BNY Mellon', 'bank', [1390777]],
  ['Barclays', 'bank', [312069]],
  ['Citadel', 'hedge', [1423053]],
  ['Bridgewater', 'hedge', [1350694]],
  ['Renaissance Technologies', 'hedge', [1037389]],
  ['Two Sigma', 'hedge', [1179392]],
  ['Millennium', 'hedge', [1273087]],
  ['D. E. Shaw', 'hedge', [1009207]],
  ['Berkshire Hathaway', 'hedge', [1067983]],
  ['Susquehanna', 'hedge', [1446194]],
  ['Jane Street', 'hedge', [1595888]],
  ['AQR', 'hedge', [1167557]],
  ['Point72', 'hedge', [1603466]],
  ['Coatue', 'hedge', [1135730]],
  ['Tiger Global', 'hedge', [1167483]],
  ['Pershing Square', 'hedge', [2026053]],
  ['Elliott', 'hedge', [1791786]],
  ['Viking Global', 'hedge', [1103804]],
  ['Lone Pine', 'hedge', [1061165]],
  ['Duquesne (Druckenmiller)', 'hedge', [1536411]],
  ['Alphabet', 'mag7', [1652044]],
  ['Amazon', 'mag7', [1018724]],
  ['NVIDIA', 'mag7', [1045810]],
  ['Intel', 'tech', [50863]],
  ['Cisco', 'tech', [858877]],
  ['AMD', 'tech', [2488]],
  ['Uber', 'tech', [1543151]],
  ['Alibaba', 'tech', [1577552]],
  ['Robinhood', 'tech', [1783879]],
  ['SoftBank', 'tech', [1065521]],
];
const MAG7 = ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'NVDA', 'TSLA'];

let lastSec = 0;
async function sec(url, as = 'json') {
  for (let i = 0; i < 4; i++) {
    const wait = 140 - (Date.now() - lastSec); if (wait > 0) await sleep(wait);
    lastSec = Date.now();
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(120000) });
      if (r.ok) return as === 'json' ? await r.json() : await r.text();
      console.log('SEC', r.status, url);
      if (r.status === 404) return null;
    } catch (e) { console.log('SEC ERR', url, e.message); }
    await sleep(2000 * (i + 1));
  }
  return null;
}
const pad = c => String(c).padStart(10, '0');

// ---- 1) find the filings for each CIK
const filingsByCik = {};
const allQuarters = new Set();
for (const [, , ciks] of FIRMS) for (const cik of ciks) {
  const s = await sec(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`);
  if (!s) continue;
  const f = s.filings.recent, list = [];
  for (let i = 0; i < f.form.length; i++) {
    if (f.form[i] !== '13F-HR') continue;
    list.push({ q: f.reportDate[i], filed: f.filingDate[i], acc: f.accessionNumber[i] });
  }
  filingsByCik[cik] = list;
  list.slice(0, 2).forEach(x => allQuarters.add(x.q));
}
const quarters = [...allQuarters].sort().reverse();
const Q = quarters[0], P = quarters.find(q => q < Q);
console.log('quarters', Q, P);

// ---- 2) download + parse info tables
function tag(block, name) {
  const m = block.match(new RegExp(`<(?:\\w+:)?${name}>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i'));
  return m ? m[1].trim() : '';
}
async function infoTable(cik, acc) {
  const dir = `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}`;
  const idx = await sec(`${dir}/index.json`);
  if (!idx) return null;
  const xmls = idx.directory.item.filter(x => /\.xml$/i.test(x.name) && !/primary_doc/i.test(x.name));
  if (!xmls.length) return null;
  xmls.sort((a, b) => (+b.size || 0) - (+a.size || 0));
  const xml = await sec(`${dir}/${xmls[0].name}`, 'text');
  if (!xml) return null;
  const pos = new Map();
  const re = /<(?:\w+:)?infoTable>([\s\S]*?)<\/(?:\w+:)?infoTable>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const b = m[1];
    if (tag(b, 'putCall')) continue;                 // skip options
    if (!/SH/i.test(tag(b, 'sshPrnamtType'))) continue; // shares only (skip bonds)
    const cusip = tag(b, 'cusip').toUpperCase();
    if (!cusip) continue;
    const val = +tag(b, 'value') || 0, sh = +tag(b, 'sshPrnamt') || 0;
    const cur = pos.get(cusip) || { n: tag(b, 'nameOfIssuer'), c: tag(b, 'titleOfClass'), sh: 0, v: 0 };
    cur.sh += sh; cur.v += val;
    pos.set(cusip, cur);
  }
  return pos;
}
async function firmQuarter(ciks, q) {
  const merged = new Map(); let found = false, filed = null;
  for (const cik of ciks) {
    const f = (filingsByCik[cik] || []).filter(x => x.q === q).sort((a, b) => b.filed.localeCompare(a.filed))[0];
    if (!f) continue;
    const pos = await infoTable(cik, f.acc);
    if (!pos) continue;
    found = true; filed = filed && filed > f.filed ? filed : f.filed;
    for (const [k, v] of pos) {
      const c = merged.get(k) || { n: v.n, c: v.c, sh: 0, v: 0 };
      c.sh += v.sh; c.v += v.v; merged.set(k, c);
    }
  }
  return found ? { pos: merged, filed } : null;
}

const firmData = [];
for (const [name, group, ciks] of FIRMS) {
  const q = await firmQuarter(ciks, Q);
  const p = P ? await firmQuarter(ciks, P) : null;
  console.log(name, q ? q.pos.size : 'none', p ? p.pos.size : 'none');
  firmData.push({ name, group, q, p });
}

// ---- 3) per-firm changes
const MIN_MOVE = 1e6; // ignore moves under $1M
for (const f of firmData) {
  f.moves = []; f.aumQ = 0; f.aumP = 0;
  if (!f.q) continue;
  for (const v of f.q.pos.values()) f.aumQ += v.v;
  if (f.p) for (const v of f.p.pos.values()) f.aumP += v.v;
  const keys = new Set([...f.q.pos.keys(), ...(f.p ? f.p.pos.keys() : [])]);
  for (const k of keys) {
    const a = f.q.pos.get(k), b = f.p ? f.p.pos.get(k) : null;
    const shQ = a ? a.sh : 0, shP = b ? b.sh : 0;
    const px = a && a.sh ? a.v / a.sh : b && b.sh ? b.v / b.sh : 0;
    let dSh = shQ - shP;
    // crude split guard: share count jumped by ~integer ratio but value barely moved
    if (a && b && shP && shQ && a.v && b.v) {
      const r = shQ / shP, vr = a.v / b.v;
      if ((Math.abs(r - Math.round(r)) < 0.02 && Math.round(r) >= 2 && vr < 1.6) ||
          (Math.abs(1 / r - Math.round(1 / r)) < 0.02 && Math.round(1 / r) >= 2 && vr > 0.6)) dSh = 0;
    }
    const d = dSh * px;
    const st = !b || !shP ? 'new' : !a || !shQ ? 'exit' : dSh > 0 ? 'add' : dSh < 0 ? 'trim' : 'hold';
    f.moves.push({ k, n: (a || b).n, c: (a || b).c, vQ: a ? a.v : 0, vP: b ? b.v : 0, d, st, pct: shP ? dSh / shP : null });
  }
}

// ---- 4) choose the securities we care about, map to tickers
const want = new Map(); // cusip -> name
for (const f of firmData) {
  if (!f.moves.length) continue;
  const top = [...f.moves].sort((a, b) => b.vQ - a.vQ).slice(0, 15);
  const buys = f.p ? f.moves.filter(m => m.d > MIN_MOVE).sort((a, b) => b.d - a.d).slice(0, 15) : [];
  const sells = f.p ? f.moves.filter(m => m.d < -MIN_MOVE).sort((a, b) => a.d - b.d).slice(0, 15) : [];
  for (const m of [...top, ...buys, ...sells]) want.set(m.k, m.n);
}
// also the biggest cross-firm net flows
const agg0 = new Map();
for (const f of firmData) for (const m of f.moves) {
  if (!f.p || Math.abs(m.d) < MIN_MOVE) continue;
  const a = agg0.get(m.k) || { n: m.n, gross: 0, cnt: 0 }; a.gross += Math.abs(m.d); a.cnt++; agg0.set(m.k, a);
}
[...agg0.entries()].sort((a, b) => b[1].cnt * 1e12 + b[1].gross - (a[1].cnt * 1e12 + a[1].gross)).slice(0, 400).forEach(([k, a]) => want.set(k, a.n));
[...agg0.entries()].sort((a, b) => b[1].gross - a[1].gross).slice(0, 300).forEach(([k, a]) => want.set(k, a.n));
console.log('securities to map', want.size);

const tick = {}; // cusip -> {t, nm}
const cusips = [...want.keys()];
for (let i = 0; i < cusips.length; i += 10) {
  const batch = cusips.slice(i, i + 10);
  const body = JSON.stringify(batch.map(c => ({ idType: 'ID_CUSIP', idValue: c, exchCode: 'US' })));
  for (let tries = 0; tries < 4; tries++) {
    try {
      const r = await fetch('https://api.openfigi.com/v3/mapping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(30000) });
      if (r.status === 429) { await sleep(20000); continue; }
      const j = await r.json();
      j.forEach((res, k) => {
        const d = res && res.data && (res.data.find(x => x.marketSector === 'Equity') || res.data[0]);
        if (d && d.ticker) tick[batch[k]] = { t: d.ticker.replace('/', '.'), nm: d.name, st: d.securityType2 || d.securityType || '' };
      });
      break;
    } catch (e) { console.log('FIGI ERR', e.message); await sleep(5000); }
  }
  await sleep(2600); // 25 req/min unauthenticated
}
console.log('mapped', Object.keys(tick).length);

// ---- 5) sectors from SEC SIC codes
const ct = await sec('https://www.sec.gov/files/company_tickers.json');
const t2cik = {};
if (ct) Object.values(ct).forEach(x => { t2cik[x.ticker.replace('-', '.')] = x.cik_str; });
function sicSector(sic, name) {
  const s = +sic;
  if (/\b(ETF|TRUST|SPDR|ISHARES|FUND|INDEX)\b/i.test(name) && !s) return 'ETFs & Funds';
  if (!s) return 'Other';
  if (s === 3674) return 'Semiconductors';
  if ((s >= 3570 && s <= 3579) || (s >= 3660 && s <= 3679) || (s >= 7370 && s <= 7379) || s === 3577 || s === 3825) return 'Technology';
  if ((s >= 2830 && s <= 2836) || (s >= 3840 && s <= 3851) || (s >= 8000 && s <= 8099) || s === 5122 || s === 8731) return 'Healthcare';
  if (s === 6798) return 'Real Estate';
  if (s >= 6000 && s <= 6799) return 'Financials';
  if ((s >= 1300 && s <= 1389) || (s >= 2900 && s <= 2999) || s === 4610 || s === 4922 || s === 4923) return 'Energy';
  if (s >= 4900 && s <= 4991) return 'Utilities';
  if ((s >= 4800 && s <= 4899) || (s >= 7810 && s <= 7819) || (s >= 2710 && s <= 2741)) return 'Communications & Media';
  if (s >= 3710 && s <= 3716) return 'Autos & EVs';
  if ((s >= 3720 && s <= 3729) || s === 3760 || s === 3761 || s === 3812) return 'Aerospace & Defense';
  if ((s >= 2000 && s <= 2199) || (s >= 2840 && s <= 2844) || s === 5411 || s === 5141) return 'Consumer Staples';
  if ((s >= 5000 && s <= 5999) || (s >= 7000 && s <= 7299) || (s >= 7900 && s <= 7999) || (s >= 2300 && s <= 2399) || (s >= 3940 && s <= 3949)) return 'Consumer & Retail';
  if ((s >= 1000 && s <= 1499) || (s >= 2800 && s <= 2829) || (s >= 3300 && s <= 3399) || (s >= 2600 && s <= 2699)) return 'Materials & Mining';
  return 'Industrials';
}
const sector = {}; // ticker -> sector
const tickersToLook = [...new Set(Object.values(tick).map(x => x.t))];
for (const t of tickersToLook) {
  const cik = t2cik[t] || t2cik[t.replace('.', '-')];
  const name = (Object.values(tick).find(x => x.t === t) || {}).nm || '';
  if (/ETF|TRUST|SPDR|ISHARES/i.test(name) && !cik) { sector[t] = 'ETFs & Funds'; continue; }
  if (!cik) { sector[t] = 'Other'; continue; }
  const s = await sec(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`);
  sector[t] = s ? (/ETF|TRUST/i.test(s.name) && !s.sic ? 'ETFs & Funds' : sicSector(s.sic, s.name)) : 'Other';
}

// ---- 6) cross-firm aggregation
const label = (k, n) => (tick[k] ? tick[k].t : null);
const groups = ['passive', 'asset', 'bank', 'hedge', 'mag7', 'tech'];
const sec2 = new Map(); // ticker -> aggregate
for (const f of firmData) {
  if (!f.p) continue;
  for (const m of f.moves) {
    const t = label(m.k, m.n); if (!t) continue;
    const a = sec2.get(t) || { t, n: tick[m.k].nm || m.n, sec: sector[t] || 'Other', buyers: [], sellers: [], newBy: [], exitBy: [], net: 0, g: Object.fromEntries(groups.map(g => [g, 0])), holders: 0, val: 0 };
    if (m.vQ > 0) { a.holders++; a.val += m.vQ; }
    if (Math.abs(m.d) >= MIN_MOVE) {
      a.net += m.d; a.g[f.group] += m.d;
      const e = [f.name, Math.round(m.d), m.st];
      if (m.d > 0) a.buyers.push(e); else a.sellers.push(e);
      if (m.st === 'new') a.newBy.push(f.name);
      if (m.st === 'exit') a.exitBy.push(f.name);
    }
    sec2.set(t, a);
  }
}
const all = [...sec2.values()];
const activeCount = (arr) => arr.filter(e => (firmData.find(f => f.name === e[0]) || {}).group !== 'passive').length;
for (const a of all) {
  a.buyers.sort((x, y) => y[1] - x[1]); a.sellers.sort((x, y) => x[1] - y[1]);
  a.ab = activeCount(a.buyers); a.as = activeCount(a.sellers);
  a.net = Math.round(a.net); for (const g of groups) a.g[g] = Math.round(a.g[g]); a.val = Math.round(a.val);
}
const slim = a => ({ t: a.t, n: a.n, sec: a.sec, net: a.net, g: a.g, ab: a.ab, as: a.as, nb: a.buyers.length, ns: a.sellers.length, newBy: a.newBy, exitBy: a.exitBy, buyers: a.buyers.slice(0, 12), sellers: a.sellers.slice(0, 12), holders: a.holders, val: a.val });

// crowd buys/sells: most active (non-index) firms moving the same way
const crowdBuys = all.filter(a => a.ab >= 3 && a.ab > a.as).sort((x, y) => (y.ab - y.as) - (x.ab - x.as) || y.net - x.net).slice(0, 40).map(slim);
const crowdSells = all.filter(a => a.as >= 3 && a.as > a.ab).sort((x, y) => (y.as - y.ab) - (x.as - x.ab) || x.net - y.net).slice(0, 40).map(slim);
const newCrowd = all.filter(a => a.newBy.length >= 2).sort((x, y) => y.newBy.length - x.newBy.length || y.net - x.net).slice(0, 30).map(slim);
const exitCrowd = all.filter(a => a.exitBy.length >= 2).sort((x, y) => y.exitBy.length - x.exitBy.length || x.net - y.net).slice(0, 30).map(slim);
// tug of war: big money on both sides
const tugOfWar = all.filter(a => a.ab >= 3 && a.as >= 3).sort((x, y) => Math.min(y.ab, y.as) - Math.min(x.ab, x.as) || Math.abs(y.net) - Math.abs(x.net)).slice(0, 30).map(slim);
// group divergence: hedge funds vs banks/asset managers moving opposite
const div = all.filter(a => {
  const h = a.g.hedge, inst = a.g.bank + a.g.asset;
  return Math.abs(h) > 50e6 && Math.abs(inst) > 50e6 && Math.sign(h) !== Math.sign(inst);
}).sort((x, y) => Math.min(Math.abs(y.g.hedge), Math.abs(y.g.bank + y.g.asset)) - Math.min(Math.abs(x.g.hedge), Math.abs(x.g.bank + x.g.asset))).slice(0, 30).map(slim);
const mag7Stocks = MAG7.map(t => sec2.get(t) || sec2.get(t === 'GOOGL' ? 'GOOG' : t)).filter(Boolean).map(slim);

// sector flows
const secAgg = {};
for (const a of all) {
  const s = secAgg[a.sec] || (secAgg[a.sec] = { sec: a.sec, net: 0, g: Object.fromEntries(groups.map(g => [g, 0])), firmsBuy: new Set(), firmsSell: new Set(), top: [] });
  s.net += a.net; for (const g of groups) s.g[g] += a.g[g];
  a.buyers.forEach(e => s.firmsBuy.add(e[0])); a.sellers.forEach(e => s.firmsSell.add(e[0]));
  s.top.push([a.t, a.net]);
}
// firm-level net per sector -> how many firms net bought vs sold the sector
const firmSec = {};
for (const f of firmData) {
  if (!f.p) continue;
  for (const m of f.moves) {
    const t = label(m.k); if (!t || Math.abs(m.d) < MIN_MOVE) continue;
    const s = sector[t] || 'Other'; const key = f.name + '|' + s;
    firmSec[key] = (firmSec[key] || 0) + m.d;
  }
}
const sectors = Object.values(secAgg).map(s => {
  let nb = 0, ns = 0;
  for (const [key, v] of Object.entries(firmSec)) if (key.endsWith('|' + s.sec)) { if (v > 0) nb++; else if (v < 0) ns++; }
  s.top.sort((x, y) => y[1] - x[1]);
  return { sec: s.sec, net: Math.round(s.net), g: Object.fromEntries(groups.map(g => [g, Math.round(s.g[g])])), firmsNetBuy: nb, firmsNetSell: ns, topBuys: s.top.slice(0, 5), topSells: s.top.slice(-5).reverse() };
}).sort((a, b) => b.net - a.net);

// firm cards
const nm = m => (tick[m.k] ? tick[m.k].t : null);
const firms = firmData.map(f => {
  if (!f.q) return { name: f.name, group: f.group, missing: true };
  const mv = f.moves.map(m => ({ ...m, t: nm(m) }));
  const top = [...mv].sort((a, b) => b.vQ - a.vQ).slice(0, 10).map(m => [m.t || m.n, Math.round(m.vQ), f.aumQ ? +(m.vQ / f.aumQ * 100).toFixed(2) : 0]);
  const buys = f.p ? mv.filter(m => m.d > MIN_MOVE).sort((a, b) => b.d - a.d).slice(0, 10).map(m => [m.t || m.n, Math.round(m.d), m.st]) : [];
  const sells = f.p ? mv.filter(m => m.d < -MIN_MOVE).sort((a, b) => a.d - b.d).slice(0, 10).map(m => [m.t || m.n, Math.round(m.d), m.st]) : [];
  const secNet = {};
  if (f.p) for (const m of mv) { if (!m.t || Math.abs(m.d) < MIN_MOVE) continue; const s = sector[m.t] || 'Other'; secNet[s] = (secNet[s] || 0) + m.d; }
  return {
    name: f.name, group: f.group, filed: f.q.filed, firstFiling: !f.p,
    aumQ: Math.round(f.aumQ), aumP: Math.round(f.aumP), nQ: f.q.pos.size, nP: f.p ? f.p.pos.size : 0,
    nNew: mv.filter(m => m.st === 'new' && m.vQ >= MIN_MOVE).length, nExit: mv.filter(m => m.st === 'exit' && m.vP >= MIN_MOVE).length,
    netBought: Math.round(mv.filter(m => m.d > 0).reduce((s, m) => s + m.d, 0)), netSold: Math.round(mv.filter(m => m.d < 0).reduce((s, m) => s + m.d, 0)),
    top, buys, sells,
    secNet: Object.entries(secNet).map(([s, v]) => [s, Math.round(v)]).sort((a, b) => b[1] - a[1]),
  };
});

const out = { built: new Date().toISOString(), Q, P, firms, crowdBuys, crowdSells, newCrowd, exitCrowd, tugOfWar, divergence: div, mag7Stocks, sectors };
await writeFile('f13.json', JSON.stringify(out) + '\n');
console.log('done', (JSON.stringify(out).length / 1e6).toFixed(2), 'MB');
