window.__P = { stage: 'start', log: [], err: null };
(async () => { try {
// 13F "Big Money Moves" builder. Runs quarterly from a GitHub Action.
// Pulls the last two 13F-HR filings for each tracked firm from SEC EDGAR,
// compares holdings, maps CUSIPs to tickers (OpenFIGI) and sectors (SEC SIC),
// and writes f13.json for the site. No Vercel functions involved.

const UA = {};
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
      const r = await fetch(url, { signal: AbortSignal.timeout(180000) });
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
  return m ? m[1].trim().replace(/&amp;/g, '&').replace(/&apos;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : '';
}
async function infoTable(cik, acc) {
  const dir = `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}`;
  const idx = await sec(`${dir}/index.json`);
  if (!idx) return null;
  const xmls = idx.directory.item.filter(x => /\.xml$/i.test(x.name) && !/primary_doc/i.test(x.name));
  if (!xmls.length) return null;
  xmls.sort((a, b) => (+b.size || 0) - (+a.size || 0));
  let xml = null;
  for (const x of xmls) { const tx = await sec(`${dir}/${x.name}`, 'text'); if (tx && /infoTable/i.test(tx)) { xml = tx; break; } }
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
  __P.stage = 'firm ' + name;
  const q = await firmQuarter(ciks, Q);
  const p = P ? await firmQuarter(ciks, P) : null;
  __P.log.push(name + ' ' + (q ? q.pos.size : 'none') + '/' + (p ? p.pos.size : 'none'));
  const partial = !!(q && p && p.pos.size >= 20 && q.pos.size < p.pos.size * 0.2);
  firmData.push({ name, group, q, p: partial ? null : p, partial });
}

// ---- 2b) map every holding to a ticker by issuer name, then re-key positions by ticker
// (fixes CUSIP changes from re-domiciles/mergers showing up as fake "new"/"exit")
__P.stage = 'mapping';
const tick = {}; // key(ticker) -> {t, nm, cik}
const ctj = await sec('https://www.sec.gov/files/company_tickers.json');
const STOP = new Set('INC CORP CORPORATION CO COMPANY LTD LIMITED PLC HLDGS HOLDINGS HLDG HOLDING GROUP GRP NEW THE COM SA NV AG SE LP LLC CL CLASS DEL DE MD NJ NY PA VA MN ORE CALIF IND TEX OHIO WIS MASS NEV FLA COLO MICH GA N V S A ADR ADS SPONSORED SPON SHS ORD ORDINARY'.split(' '));
const ABBR = { SYSTEMS: 'SYS', SYSTEM: 'SYS', AMERICA: 'AMER', AMERICAN: 'AMERN', MATERIALS: 'MATLS', INTERNATIONAL: 'INTL', INTERNATL: 'INTL', INSTRUMENTS: 'INSTRS', MACHINES: 'MACHS', PACIFIC: 'PAC', FINANCIAL: 'FINL', PETROLEUM: 'PETE', RESOURCES: 'RES', SERVICES: 'SVCS', SERVICE: 'SVC', PROPERTY: 'PPTY', PROPERTIES: 'PPTYS', POWER: 'PWR', COMPANIES: 'COS', TECHNOLOGIES: 'TECH', TECHNOLOGY: 'TECH', TECHNOLOGIE: 'TECH', TECHNOLOG: 'TECH', TECHNOLO: 'TECH', TECHNOL: 'TECH', TECHN: 'TECH', PHARMACEUTICALS: 'PHARMA', PHARMACEUTICAL: 'PHARMA', PHARMACEUTICA: 'PHARMA', MANAGEMENT: 'MGMT', INDUSTRIES: 'INDS', LABORATORIES: 'LABS', NATIONAL: 'NATL', GENERAL: 'GEN', ENTERTAINMENT: 'ENTMT', CAPITAL: 'CAP', PRODUCTS: 'PRODS', ELECTRIC: 'ELEC', INSURANCE: 'INS', MEDICAL: 'MED', COMMUNICATIONS: 'COMMUNICATIONS', COMMUNICATION: 'COMMUNICATIONS', SEMICONDUCTORS: 'SEMICONDUCTOR', ENTERPRISES: 'ENTERPRISES', SOLUTIONS: 'SOLUTIONS', INVESTMENT: 'INVT', INVESTMENTS: 'INVTS', BANCORPORATION: 'BANCORP', DEVELOPMENT: 'DEV', ENGINEERING: 'ENGR', EQUIPMENT: 'EQUIP', CORPORATE: 'CORP', CHEMICAL: 'CHEM', CHEMICALS: 'CHEMS', MANUFACTURING: 'MFG', MANUFACTURIN: 'MFG', MANUFACTURI: 'MFG', MANUFACTUR: 'MFG', MANUFACTU: 'MFG', MANUFACT: 'MFG', MANUFAC: 'MFG', MANUF: 'MFG', HOTELS: 'HOTELS', RESTAURANTS: 'RESTAURANTS', ADVANCED: 'ADVANCED', DEVICES: 'DEVICES', BIOSCIENCES: 'BIOSCIENCES', THERAPEUTICS: 'THERAPEUTICS', ENERGY: 'ENERGY', AUTOMATIC: 'AUTOMATIC', SCIENTIFIC: 'SCIENTIFIC', SCIENCES: 'SCIENCES', TELECOMMUNICATIONS: 'TELECOM', HEALTHCARE: 'HEALTHCARE', TRANSPORTATION: 'TRANSN', MORTGAGE: 'MTG', REALTY: 'RLTY', TRUST: 'TR', FUNDS: 'FDS', FUND: 'FD', SOUTHERN: 'SOUTHN', NORTHERN: 'NORTHN', WESTERN: 'WESTN', EASTERN: 'EASTN', AND: '' };
const norm = x => String(x || '').toUpperCase().replace(/&AMP;/g, '&').replace(/&/g, ' AND ').replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).map(w => (w in ABBR ? ABBR[w] : w)).filter(w => w && !STOP.has(w)).join(' ');
const byName = new Map(); const byCik = {}; const byCompact = new Map(); const bySorted = new Map();
Object.values(ctj).forEach(x => {
  if (/-P|\.P|-W|-U|-R$/.test(x.ticker)) return;
  (byCik[x.cik_str] = byCik[x.cik_str] || []).push(x.ticker.replace('-', '.'));
  const k = norm(x.title); if (k && !byName.has(k)) byName.set(k, x.cik_str);
  const kc = k.replace(/ /g, ''); if (kc.length >= 5 && !byCompact.has(kc)) byCompact.set(kc, x.cik_str);
  const ks = k.split(' ').sort().join(' '); if (k.indexOf(' ') > 0 && !bySorted.has(ks)) bySorted.set(ks, x.cik_str);
});
const sorted = [...byName.keys()].sort();
function lb(k) { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < k) lo = m + 1; else hi = m; } return lo; }
function matchName(n) {
  const k = norm(n); if (!k) return null;
  if (byName.has(k)) return byName.get(k);
  const kc = k.replace(/ /g, ''); if (kc.length >= 5 && byCompact.has(kc)) return byCompact.get(kc);
  const ks = k.split(' ').sort().join(' '); if (k.indexOf(' ') > 0 && bySorted.has(ks)) return bySorted.get(ks);
  { // last word truncated: e.g. 'SPACE EXPLORATION TECHN' vs 'SPACE EXPLORATION TECHNOLOGIES'
    const w = k.split(' ');
    if (w.length >= 2) {
      const k0 = w.slice(0, -1).join(' '), lw = w[w.length - 1]; let best = null;
      for (let i = lb(k0 + ' '); i < sorted.length && i < lb(k0 + ' ') + 60; i++) { const nm = sorted[i]; if (!nm.startsWith(k0 + ' ')) break; const nx = nm.slice(k0.length + 1).split(' ')[0]; if (lw.length >= 3 && (nx.startsWith(lw) || lw.startsWith(nx)) && (!best || nm.length < best.length)) best = nm; }
      if (best) return byName.get(best);
    }
  }
  if (k.length >= 5) { // truncated 13F name: a company title that starts with it
    let best = null;
    for (let i = lb(k); i < sorted.length && i < lb(k) + 40; i++) { const nm = sorted[i]; if (!nm.startsWith(k)) break; if (nm.startsWith(k + ' ') && (!best || nm.length < best.length)) best = nm; }
    if (best) return byName.get(best);
  }
  const w = k.split(' '); // longer 13F name: drop trailing words
  for (let j = w.length - 1; j >= 1; j--) { const kk = w.slice(0, j).join(' '); if (kk.length >= 6 && byName.has(kk)) return byName.get(kk); }
  return null;
}
function resolve(n, cls) {
  const cik = matchName(n); if (!cik) return null;
  const ts = byCik[cik]; if (!ts || !ts.length) return null;
  let t = ts[0];
  if (ts.length > 1) {
    const clean = ts.filter(x => !/(\.|^.{4})[A-Z]*P[A-Z]?$/.test(x) || x.length <= 3);
    const base = (clean.length ? clean : ts);
    t = base.find(x => x.length <= 4 && !/[YF]$/.test(x)) || base[0];
    if (/\bCL(ASS)?\s*C\b|CAP STK CL C/i.test(cls)) t = ts.find(x => /C$/.test(x) && x !== ts[0]) || ts[1];
    else if (/\bCL(ASS)?\s*B\b/i.test(cls)) t = ts.find(x => /B$/.test(x)) || ts[0];
  }
  if (!tick[t]) tick[t] = { t, nm: n, cik };
  return t;
}
const keyOf = new Map();
for (const f of firmData) for (const side of [f.q, f.p]) {
  if (!side) continue;
  const re2 = new Map();
  for (const [c, v] of side.pos) {
    let k = keyOf.get(c);
    if (!k) { k = resolve(v.n, v.c) || ('C:' + c); keyOf.set(c, k); }
    const cur = re2.get(k) || { n: v.n, c: v.c, sh: 0, v: 0 };
    cur.sh += v.sh; cur.v += v.v; re2.set(k, cur);
  }
  side.pos = re2;
}
console.log('mapped tickers', Object.keys(tick).length); window.__FD = firmData; window.__KO = keyOf; window.__TK = tick;

// ---- 3) per-firm changes
const MIN_MOVE = 1e6; // ignore moves under $1M
// detect stock splits globally: if most firms' share counts moved by the same whole-number ratio, it's a split
const splitF = new Map();
{
  const R = new Map();
  for (const f of firmData) if (f.q && f.p) for (const [k, a] of f.q.pos) { const b = f.p.pos.get(k); if (b && b.sh > 0 && a.sh > 0) { if (!R.has(k)) R.set(k, []); R.get(k).push(a.sh / b.sh); } }
  for (const [k, arr] of R) {
    if (arr.length < 3) continue; arr.sort((x, y) => x - y);
    const med = arr[arr.length >> 1], n = Math.round(med), n2 = Math.round(1 / med);
    if (n >= 2 && Math.abs(med - n) / n < 0.03) splitF.set(k, n);
    else if (n2 >= 2 && Math.abs(1 / med - n2) / n2 < 0.03) splitF.set(k, 1 / n2);
  }
  window.__SPLITS = [...splitF.entries()];
}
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
    const fct = splitF.get(k) || 1;
    const shPa = shP * fct;
    let dSh = shQ - shPa;
    const d = dSh * px;
    const st = !b || !shP ? 'new' : !a || !shQ ? 'exit' : dSh > 0 ? 'add' : dSh < 0 ? 'trim' : 'hold';
    f.moves.push({ k, n: (a || b).n, c: (a || b).c, vQ: a ? a.v : 0, vP: b ? b.v : 0, d, st, pct: shPa ? dSh / shPa : null });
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

__P.stage = 'sectors';

// ---- 5) sectors from SEC SIC codes
const t2cik = {}; Object.values(tick).forEach(x => { t2cik[x.t] = x.cik; });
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
const tickersToLook = [...new Set([...want.keys()].concat([...agg0.entries()].filter(([k, a]) => a.gross >= 50e6 || a.cnt >= 3).map(([k]) => k)).filter(k => tick[k]).concat(MAG7.filter(t => tick[t])))]; window.__WANT = want; window.__SECT = sector; __P.nSect = tickersToLook.length;
for (const t of tickersToLook) {
  const cik = t2cik[t] || t2cik[t.replace('.', '-')];
  const name = (tick[t] || {}).nm || '';
  if (/ETF|TRUST|SPDR|ISHARES/i.test(name) && !cik) { sector[t] = 'ETFs & Funds'; continue; }
  if (!cik) { sector[t] = 'Other'; continue; }
  let s = await sec(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`);
  if (!s) { await sleep(3000); s = await sec(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`); }
  if (!s) __P.secFail = (__P.secFail || 0) + 1;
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
    name: f.name, group: f.group, filed: f.q.filed, firstFiling: !f.p && !f.partial, partial: !!f.partial,
    aumQ: Math.round(f.aumQ), aumP: Math.round(f.aumP), nQ: f.q.pos.size, nP: f.p ? f.p.pos.size : 0,
    nNew: mv.filter(m => m.st === 'new' && m.vQ >= MIN_MOVE).length, nExit: mv.filter(m => m.st === 'exit' && m.vP >= MIN_MOVE).length,
    netBought: Math.round(mv.filter(m => m.d > 0).reduce((s, m) => s + m.d, 0)), netSold: Math.round(mv.filter(m => m.d < 0).reduce((s, m) => s + m.d, 0)),
    top, buys, sells,
    secNet: Object.entries(secNet).map(([s, v]) => [s, Math.round(v)]).sort((a, b) => b[1] - a[1]),
  };
});

__P.stage='done';
const out = { built: new Date().toISOString(), Q, P, firms, crowdBuys, crowdSells, newCrowd, exitCrowd, tugOfWar, divergence: div, mag7Stocks, sectors };
window.__OUT = JSON.stringify(out);
console.log('done', (window.__OUT.length / 1e6).toFixed(2), 'MB');

} catch (e) { __P.err = String(e && e.stack || e).slice(0, 400); } })();
