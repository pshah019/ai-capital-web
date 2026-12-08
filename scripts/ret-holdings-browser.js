// Retirement Research holdings builder (runs in a browser tab on www.sec.gov; SEC blocks cloud servers).
// Reads N-PORT filings for the Vanguard 500 Index Fund and Vanguard Target Retirement funds,
// maps holdings to tickers + SIC sectors, writes window.__RH (JSON string) -> ret-holdings.json
window.__P = { stage: 'start', err: null };
(async () => { try {
const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastSec = 0;
async function sec(url, as = 'json') {
  for (let i = 0; i < 4; i++) {
    const w = 140 - (Date.now() - lastSec); if (w > 0) await sleep(w); lastSec = Date.now();
    try { const r = await fetch(url); if (r.ok) return as === 'json' ? await r.json() : await r.text(); if (r.status === 404) return null; } catch (e) {}
    await sleep(1500 * (i + 1));
  }
  return null;
}
const pad = c => String(c).padStart(10, '0');
async function latestSeries(cik) {
  const s = await sec(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`); const f = s.filings.recent;
  const latest = f.form.map((v, i) => v === 'NPORT-P' ? f.reportDate[i] : null).filter(Boolean)[0];
  const out = [];
  for (let i = 0; i < f.form.length; i++) {
    if (f.form[i] !== 'NPORT-P' || f.reportDate[i] !== latest) continue;
    const url = `https://www.sec.gov/Archives/edgar/data/${cik}/${f.accessionNumber[i].replace(/-/g, '')}/primary_doc.xml`;
    out.push({ url, filed: f.filingDate[i] });
  }
  return { latest, out };
}
const tag = (b, n) => { const m = b.match(new RegExp(`<${n}>([\\s\\S]*?)</${n}>`)); return m ? m[1].trim().replace(/&amp;/g, '&') : ''; };
function parse(xml) {
  const rows = []; const re = /<invstOrSec>([\s\S]*?)<\/invstOrSec>/g; let m;
  while ((m = re.exec(xml))) { const b = m[1]; rows.push({ n: tag(b, 'name'), title: tag(b, 'title'), cusip: tag(b, 'cusip'), pct: +tag(b, 'pctVal') || 0, val: +tag(b, 'valUSD') || 0, cat: tag(b, 'assetCat'), ctry: tag(b, 'invCountry') }); }
  return { sid: (xml.match(/<seriesId>([^<]*)/) || [])[1] || '', name: (xml.match(/<seriesName>([^<]*)/) || [])[1] || '', date: (xml.match(/<repPdDate>([^<]*)/) || [])[1] || '', net: +((xml.match(/<netAssets>([^<]*)/) || [])[1] || 0), rows };
}
__P.stage = 'tickers';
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

function pickTicker(cik, cls) {
  const ts = byCik[cik]; if (!ts || !ts.length) return null;
  let t = ts[0];
  if (ts.length > 1) {
    const clean = ts.filter(x => !/(\.|^.{4})[A-Z]*P[A-Z]?$/.test(x) || x.length <= 3);
    const base = clean.length ? clean : ts;
    t = base.find(x => x.length <= 4 && !/[YF]$/.test(x)) || base[0];
    if (/CL(ASS)?[\s-]*C\b/i.test(cls)) t = ts.find(x => /C$/.test(x) && x !== ts[0]) || ts.find(x => x === 'GOOG') || t;
    else if (/CL(ASS)?[\s-]*A\b/i.test(cls) && ts.includes('GOOGL')) t = 'GOOGL';
    else if (/CL(ASS)?[\s-]*B\b/i.test(cls)) t = ts.find(x => /B$/.test(x)) || t;
  }
  return t;
}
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

// ---- S&P 500 index funds (weights averaged across fund companies; they track the same index)
const SPF = [
  { fam: 'Vanguard', cik: 36405, re: /^VANGUARD 500 INDEX FUND$/ },
  { fam: 'Fidelity', cik: 819118, re: /^FIDELITY 500 INDEX FUND$/ },
  { fam: 'State Street', cik: 1107414, re: /(EQUITY 500 INDEX|S&P 500 INDEX)/ },
];
const docCache = {};
async function seriesDocs(cik) {
  if (docCache[cik]) return docCache[cik];
  const ls = await latestSeries(cik); const docs = [];
  for (const x of ls.out) { const xml = await sec(x.url, 'text'); if (xml) docs.push({ xml, name: (xml.match(/<seriesName>([^<]*)/) || [])[1] || '', filed: x.filed }); }
  docCache[cik] = docs; __P.log = (__P.log || []).concat([cik + ':' + docs.length]); return docs;
}
__P.stage = 'sp500';
const spFunds = [];
const wsum = new Map(); let unmatched = 0, spDate = '', spFiled = '', spNet = 0, spN = 0;
for (const f of SPF) {
  const docs = await seriesDocs(f.cik);
  const d = docs.find(x => f.re.test(x.name.toUpperCase().replace(/[®™]/g, '').trim()));
  if (!d) continue;
  const sp = parse(d.xml); spFunds.push({ fam: f.fam, name: sp.name, date: sp.date, net: Math.round(sp.net) });
  if (!spDate || sp.date > spDate) { spDate = sp.date; spFiled = d.filed; }
  spNet += sp.net; spN = Math.max(spN, sp.rows.length);
  const tot = sp.rows.filter(r => r.cat === 'EC' && r.pct > 0).reduce((a, r) => a + r.pct, 0) || 100;
  for (const r of sp.rows) {
    if (r.cat !== 'EC' || r.pct <= 0) continue;
    const cik = matchName(r.n) || matchName(r.title);
    const t = cik ? pickTicker(cik, r.title + ' ' + r.n) : null;
    if (!t) { unmatched += r.pct / SPF.length; continue; }
    const cur = wsum.get(t) || { t, n: r.n, cik, w: 0, k: 0 }; cur.w += r.pct / tot * 100; wsum.set(t, cur);
  }
}
if (!spFunds.length) throw new Error('no S&P 500 fund filings found');
const hold = [...wsum.values()].map(h => ({ ...h, w: h.w / spFunds.length })).sort((a, b) => b.w - a.w);
const eq = { length: spN };
const sp = { date: spDate, filed: spFiled, net: spNet };
__P.stage = 'sectors ' + hold.length;
for (const h of hold) {
  const s = await sec(`https://data.sec.gov/submissions/CIK${pad(h.cik)}.json`);
  h.sec = s ? sicSector(s.sic, s.name) : 'Other';
  if (h.sec === 'Other' && s && /REIT|REALTY|PROPERT/i.test(s.name)) h.sec = 'Real Estate';
}
const secShare = {};
for (const h of hold) secShare[h.sec] = (secShare[h.sec] || 0) + h.w;
const totEq = hold.reduce((a, h) => a + h.w, 0);

// ---- Total US stock market fund (what VTI / ITOT / SCHB-type funds hold): sector mix
__P.stage = 'total-market';
const secByCik = {}; hold.forEach(h => { secByCik[h.cik] = h.sec; });
let totalMarket = null;
{
  const docs = await seriesDocs(36405);
  const d = docs.find(x => /TOTAL STOCK MARKET INDEX FUND/.test(x.name.toUpperCase()));
  if (d) {
    const tm = parse(d.xml);
    const rows = tm.rows.filter(r => r.cat === 'EC' && r.pct > 0).sort((a, b) => b.pct - a.pct);
    const totW = rows.reduce((a, r) => a + r.pct, 0) || 100;
    const share = {}; let cov = 0, n = 0; const top = [];
    for (const r of rows) {
      if (cov / totW > 0.95 || n >= 1600) break;
      n++;
      const cik = matchName(r.n) || matchName(r.title); if (!cik) continue;
      if (!(cik in secByCik)) { const sj = await sec(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`); secByCik[cik] = sj ? sicSector(sj.sic, sj.name) : 'Other'; if (secByCik[cik] === 'Other' && sj && /REIT|REALTY|PROPERT/i.test(sj.name)) secByCik[cik] = 'Real Estate'; }
      share[secByCik[cik]] = (share[secByCik[cik]] || 0) + r.pct; cov += r.pct;
      if (top.length < 10) top.push([pickTicker(cik, r.title + ' ' + r.n) || r.n, +(r.pct / totW * 100).toFixed(2)]);
    }
    totalMarket = { name: tm.name, n: rows.length, coveredPct: +(cov / totW * 100).toFixed(1), top10: +top.reduce((a, x) => a + x[1], 0).toFixed(2), topList: top, sectorShare: Object.entries(share).map(([k, v]) => [k, +(v / cov * 100).toFixed(2)]).sort((a, b) => b[1] - a[1]) };
  }
}

// ---- Target-date families (fund-of-funds look-through, classified by holding type/name)
const TDF = [
  { fam: 'Vanguard', cik: 752177, re: /VANGUARD TARGET RETIREMENT (\d{4}) FUND/ },
  { fam: 'Fidelity', series: 'Freedom Index', cik: 880195, re: /^FIDELITY FREEDOM INDEX (\d{4}|RETIREMENT|INCOME) FUND/ },
  { fam: 'Fidelity', series: 'Freedom', cik: 880195, re: /^FIDELITY FREEDOM (\d{4}|RETIREMENT|INCOME) FUND/ },
  { fam: 'Fidelity', series: 'Freedom Blend', cik: 880195, re: /^FIDELITY FREEDOM BLEND (\d{4}|RETIREMENT|INCOME) FUND/ },
  { fam: 'Fidelity', series: 'Advisor Freedom', cik: 880195, re: /^FIDELITY ADVISOR FREEDOM (\d{4}|RETIREMENT|INCOME) FUND/ },
  { fam: 'Fidelity', series: 'Flex Freedom Blend', cik: 880195, re: /^FIDELITY FLEX FREEDOM BLEND (\d{4}|RETIREMENT|INCOME) FUND/ },
  { fam: 'Fidelity', series: 'Sustainable Target Date', cik: 880195, re: /^FIDELITY SUSTAINABLE TARGET DATE (\d{4}|RETIREMENT|INCOME) FUND/ },
  { fam: 'BlackRock', cik: 893818, re: /LIFEPATH INDEX (\d{4}) FUND/ },
  { fam: 'T. Rowe Price', cik: 1177017, re: /T\.? ?ROWE PRICE RETIREMENT (\d{4}) FUND/ },
  { fam: 'JPMorgan', cik: 1217286, re: /SMARTRETIREMENT (?:BLEND )?(\d{4}) FUND/ },
  { fam: 'State Street', cik: 1107414, re: /STATE STREET TARGET RETIREMENT (\d{4}) FUND/ },
  { fam: 'Schwab', cik: 904333, re: /SCHWAB TARGET (\d{4}) INDEX FUND/ },
];
function kindOf(r) {
  const n = (r.n + ' ' + r.title).toUpperCase();
  const intl = /INTERNATIONAL|INTL|GLOBAL EX|EX[- ]?U\.?S|EMERGING|DEVELOPED|EAFE|EUROPE|PACIFIC|WORLD EX|NON-U\.?S|FOREIGN|OVERSEAS|ACWI EX/.test(n) || (r.ctry && r.ctry !== 'US' && r.cat === 'EC');
  if (/MONEY MARKET|LIQUIDITY|CASH RESERVE|SHORT-TERM INVESTMENT|GOVERNMENT PORTFOLIO|TREASURY PORTFOLIO|PRIME MONEY|STIF/.test(n) || r.cat === 'STIV') return 'other';
  if (/INFLATION|TIPS/.test(n)) return 'tips';
  if (/REAL ESTATE|REIT|COMMODIT/.test(n)) return 'other';
  if (/BOND|INCOME FUND|TREASURY|FIXED|CREDIT|DURATION|MORTGAGE|GOVERNMENT|GOVT|AGGREGATE|HIGH YIELD|FLOATING|LOAN|SECURITIZED|CORE PLUS|CORPORATE|DEBT/.test(n) || /^DBT|^ABS/.test(r.cat)) return intl ? 'intlBond' : 'usBond';
  if (r.cat === 'EC' || r.cat === 'RF' || r.cat === 'EP' || /STOCK|EQUITY|INDEX|500|GROWTH|VALUE|CAP|MARKET/.test(n)) return intl ? 'intlStock' : 'usStock';
  return 'other';
}
__P.stage = 'target-date';
const mfj = await sec('https://www.sec.gov/files/company_tickers_mf.json');
const bySeries = {}; if (mfj && mfj.data) mfj.data.forEach(r => { (bySeries[r[1]] = bySeries[r[1]] || []).push(r[3]); });
const td = [];
for (const f of TDF) {
  let docs = [];
  try { docs = await seriesDocs(f.cik); } catch (e) { continue; }
  for (const d of docs) {
    const nm = d.name.toUpperCase().replace(/[®™]/g, '').replace(/\s+/g, ' ').trim();
    const m = nm.match(f.re); if (!m) continue;
    const y = /^\d+$/.test(m[1]) ? +m[1] : 0; if (y && (y < 2005 || y > 2075)) continue;
    const ser = f.series || '';
    if (td.some(x => x.fam === f.fam && (x.series || '') === ser && x.year === y)) continue;
    const p = parse(d.xml);
    const mix = { usStock: 0, intlStock: 0, usBond: 0, intlBond: 0, tips: 0, other: 0 };
    for (const r of p.rows) { if (r.pct > 0) mix[kindOf(r)] += r.pct; }
    const tot = Object.values(mix).reduce((a, b) => a + b, 0) || 100;
    for (const k in mix) mix[k] = +(mix[k] / tot * 100).toFixed(2);
    td.push({ fam: f.fam, series: ser, year: y, sid: p.sid, tickers: (bySeries[p.sid] || []).sort(), name: p.name.replace(/\s+/g, ' ').trim(), date: p.date, net: Math.round(p.net), mix, holdings: p.rows.filter(r => r.pct > 0.5).sort((a, b) => b.pct - a.pct).slice(0, 12).map(r => [r.n, +r.pct.toFixed(2), kindOf(r)]) });
  }
}
td.sort((a, b) => a.fam.localeCompare(b.fam) || (a.series || '').localeCompare(b.series || '') || a.year - b.year);
__P.stage = 'done';
window.__RH = JSON.stringify({
  built: new Date().toISOString(), asOf: sp.date, filed: sp.filed,
  fund: { name: 'Typical S&P 500 index fund', funds: spFunds, net: Math.round(sp.net), n: eq.length, coveredPct: +totEq.toFixed(2), unmatchedPct: +unmatched.toFixed(2) },
  top10: +hold.slice(0, 10).reduce((a, h) => a + h.w, 0).toFixed(2),
  holdings: hold.map(h => [h.t, h.n, +h.w.toFixed(4), h.sec]),
  sectorShare: Object.entries(secShare).map(([k, v]) => [k, +v.toFixed(2)]).sort((a, b) => b[1] - a[1]),
  totalMarket,
  targetDate: td,
});
} catch (e) { __P.err = String(e && e.stack || e).slice(0, 500); } })();
