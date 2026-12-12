// Layoff Tracker: reads state WARN CSVs produced by warn-scraper (in ./warnout),
// keeps notices from S&P 500 / big tech / big finance companies, writes warn.json.
import fs from 'node:fs';
import path from 'node:path';

const OUT = 'warn.json';
const DIR = process.argv[2] || 'warnout';
const today = new Date();
const iso = d => d.toISOString().slice(0, 10);
const daysAgo = n => iso(new Date(today.getTime() - n * 864e5));

// ---------- CSV ----------
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}
function walk(d) { let o = []; if (!fs.existsSync(d)) return o; for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) o = o.concat(walk(p)); else if (/\.csv$/i.test(f)) o.push(p); } return o; }

// ---------- dates & numbers ----------
function toDate(v) {
  if (!v) return null; v = String(v).trim(); if (!v) return null;
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = v.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/); if (m) { let y = +m[3]; if (y < 100) y += 2000; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; }
  if (/^\d{5}(\.\d+)?$/.test(v)) { const d = new Date(Date.UTC(1899, 11, 30) + parseFloat(v) * 864e5); return iso(d); } // Excel serial
  const d = new Date(v); return isNaN(d) ? null : iso(d);
}
const toNum = v => { const n = parseInt(String(v || '').replace(/[^0-9]/g, ''), 10); return isNaN(n) ? null : n; };

// ---------- column detection ----------
function pick(hdr, res, avoid) {
  for (const re of res) { const i = hdr.findIndex(h => re.test(h) && !(avoid && avoid.test(h))); if (i >= 0) return i; }
  return -1;
}
function columns(hdr) {
  const h = hdr.map(x => String(x || '').toLowerCase().trim());
  return {
    co: pick(h, [/^company/, /company name/, /employer/, /business name/, /^business$/, /^company$/, /^name$/, /organization/, /name/], /contact|address|parent/),
    jobs: pick(h, [/employees affected/, /affected/, /no\.? of employees/, /number of (employees|workers)/, /employees/, /workers/, /total/, /jobs/, /^number$/]),
    notice: pick(h, [/notice date/, /date of notice/, /received/, /warn date/, /notification date/, /date notified/, /^date$/, /notice/], /effective|layoff|closing|closure|separation/),
    eff: pick(h, [/effective/, /layoff date/, /closing date/, /closure date/, /separation/, /begin/, /start date/]),
    city: pick(h, [/city/, /location/, /address/, /county/, /region/, /site/]),
    type: pick(h, [/closure.*layoff|layoff.*closure/, /notice type/, /type/, /closing or layoff/, /event/]),
  };
}

// ---------- company matching ----------
const H = JSON.parse(fs.readFileSync('ret-holdings.json', 'utf8'));
const STOP = new Set(['inc', 'incorporated', 'llc', 'l', 'c', 'corp', 'corporation', 'co', 'company', 'companies', 'ltd', 'limited', 'lp', 'llp', 'plc', 'na', 'n', 'a', 'the', 'holdings', 'holding', 'group', 'class', 'cl', 'sa', 'nv', 'ag', 'se', 'de', 'dba', 'd', 'b']);
const GENERIC = new Set(['services', 'service', 'usa', 'us', 'america', 'americas', 'north', 'operations', 'stores', 'store', 'retail', 'corporate', 'distribution', 'fulfillment', 'logistics', 'technologies', 'technology', 'enterprises', 'international', 'global', 'national', 'association', 'bank', 'of', 'and', 'solutions', 'systems', 'manufacturing', 'supply', 'chain', 'transportation', 'center', 'centers', 'facility', 'plant', 'division', 'west', 'east', 'south', 'central', 'east', 'east']);
const toks = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/\.com\b/g, ' com').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
const core = s => toks(s).filter(w => !STOP.has(w));
// known brands / subsidiaries that file WARN notices under their own names
const ALIAS = {
  GOOGL: ['google', 'youtube', 'alphabet'], AMZN: ['amazon', 'amazon com', 'whole foods market', 'zappos', 'amazon web services'], META: ['meta platforms', 'facebook', 'instagram', 'whatsapp'],
  MSFT: ['microsoft', 'linkedin', 'activision blizzard', 'blizzard entertainment', 'github', 'nuance communications'], AAPL: ['apple'], NVDA: ['nvidia'], TSLA: ['tesla'], ORCL: ['oracle', 'oracle america', 'cerner'],
  CRM: ['salesforce', 'slack technologies', 'tableau software', 'mulesoft'], INTC: ['intel'], CSCO: ['cisco systems', 'splunk'], IBM: ['ibm', 'international business machines'], ADBE: ['adobe'], AMD: ['advanced micro devices', 'xilinx'],
  QCOM: ['qualcomm'], AVGO: ['broadcom', 'vmware'], NFLX: ['netflix'], PYPL: ['paypal', 'venmo'], UBER: ['uber technologies', 'uber'], INTU: ['intuit'], NOW: ['servicenow'], PANW: ['palo alto networks'],
  JPM: ['jpmorgan chase', 'jpmorgan', 'jp morgan', 'chase bank', 'jpmorgan chase bank'], BAC: ['bank of america', 'merrill lynch'], C: ['citibank', 'citigroup', 'citi'], WFC: ['wells fargo'], GS: ['goldman sachs'], MS: ['morgan stanley'],
  SCHW: ['charles schwab', 'td ameritrade'], AXP: ['american express'], COF: ['capital one', 'discover financial'], BK: ['bank of new york mellon', 'bny mellon'], USB: ['u s bank', 'us bancorp'], PNC: ['pnc bank', 'pnc financial'], BLK: ['blackrock'],
  DIS: ['walt disney', 'disney', 'espn', 'abc'], WMT: ['walmart', 'wal mart', 'sam s club', 'sams club'], TGT: ['target corporation', 'target stores'], COST: ['costco wholesale', 'costco'], HD: ['home depot'], LOW: ['lowe s home centers', 'lowes home centers', 'lowe s companies'],
  CVS: ['cvs pharmacy', 'cvs health', 'aetna'], UNH: ['unitedhealth', 'united healthcare', 'optum'], SBUX: ['starbucks'], NKE: ['nike'], MCD: ['mcdonald s'], KO: ['coca cola'], PEP: ['pepsico', 'frito lay', 'quaker oats'],
  BA: ['boeing'], LMT: ['lockheed martin'], RTX: ['raytheon', 'pratt and whitney', 'collins aerospace'], GE: ['ge aerospace', 'general electric'], GM: ['general motors'], F: ['ford motor'], CAT: ['caterpillar'], DE: ['deere'],
  UPS: ['united parcel service', 'ups supply chain'], FDX: ['fedex', 'federal express'], T: ['at t', 'at t services', 'at t mobility'], VZ: ['verizon'], TMUS: ['t mobile'], CMCSA: ['comcast', 'nbcuniversal'], WBD: ['warner bros'],
  PFE: ['pfizer'], JNJ: ['johnson and johnson', 'janssen'], MRK: ['merck sharp', 'merck and co'], ABBV: ['abbvie', 'allergan'], LLY: ['eli lilly'], AMGN: ['amgen'], GILD: ['gilead sciences'], BMY: ['bristol myers squibb'],
};
const MANUAL_EXCLUDE = [/delta dental/, /target logistics/, /apple leisure/, /ford models/, /oracle (health|of)/];
const index = [];
for (const [t, n] of H.holdings.map(h => [h[0], h[1]])) {
  const names = new Set([core(n).join(' ')]);
  (ALIAS[t] || []).forEach(a => names.add(core(a).join(' ')));
  names.forEach(nm => { if (nm && nm.length >= 3) index.push({ t, n, nm, w: nm.split(' ') }); });
}
index.sort((a, b) => b.w.length - a.w.length); // longest names first
function matchCo(raw) {
  const s = String(raw || '').toLowerCase();
  if (MANUAL_EXCLUDE.some(re => re.test(s))) return null;
  const w = core(raw); if (!w.length) return null;
  for (const e of index) {
    if (w.length < e.w.length) continue;
    let ok = true; for (let i = 0; i < e.w.length; i++) if (w[i] !== e.w[i]) { ok = false; break; }
    if (!ok) continue;
    const rest = w.slice(e.w.length);
    // allow only generic trailing words ("Services", "USA", "of California", state names...)
    if (rest.every(x => GENERIC.has(x) || STATES.has(x) || /^\d+$/.test(x))) return e;
    if (e.w.length >= 2 && rest.length <= 2) return e; // multi-word names are specific enough
  }
  return null;
}
const STATES = new Set('alabama alaska arizona arkansas california colorado connecticut delaware florida georgia hawaii idaho illinois indiana iowa kansas kentucky louisiana maine maryland massachusetts michigan minnesota mississippi missouri montana nebraska nevada hampshire jersey mexico york carolina dakota ohio oklahoma oregon pennsylvania rhode island tennessee texas utah vermont virginia washington wisconsin wyoming new'.split(' '));

// ---------- read all states ----------
const files = walk(DIR);
const states = [], notices = [];
for (const f of files) {
  const st = path.basename(f).replace(/\.csv$/i, '').toUpperCase().slice(0, 2);
  let rows; try { rows = parseCSV(fs.readFileSync(f, 'utf8')); } catch { states.push({ st, ok: false }); continue; }
  if (rows.length < 2) { states.push({ st, ok: false, rows: 0 }); continue; }
  const c = columns(rows[0]);
  let newest = null, kept = 0;
  for (const r of rows.slice(1)) {
    const nd = toDate(r[c.notice]) || toDate(r[c.eff]);
    if (nd && (!newest || nd > newest) && nd <= iso(today)) newest = nd;
    if (!nd || nd < daysAgo(400) || nd > daysAgo(-120)) continue;
    const m = matchCo(r[c.co]); if (!m) continue;
    kept++;
    notices.push({ t: m.t, n: m.n, co: String(r[c.co] || '').trim().slice(0, 90), st, city: c.city >= 0 ? String(r[c.city] || '').trim().slice(0, 60) : '', jobs: c.jobs >= 0 ? toNum(r[c.jobs]) : null,
      notice: nd, eff: c.eff >= 0 ? toDate(r[c.eff]) : null, type: c.type >= 0 ? String(r[c.type] || '').trim().slice(0, 40) : '' });
  }
  states.push({ st, ok: true, rows: rows.length - 1, newest, kept, cols: Object.fromEntries(Object.entries(c).map(([k, i]) => [k, i >= 0 ? rows[0][i] : null])) });
}
// de-duplicate (same company, state, date, city, jobs)
const seen = new Set();
const uniq = notices.filter(x => { const k = [x.t, x.st, x.notice, x.city, x.jobs].join('|'); if (seen.has(k)) return false; seen.add(k); return true; })
  .sort((a, b) => b.notice.localeCompare(a.notice));
// per-company rollups
function roll(days) {
  const cut = daysAgo(days), by = {};
  uniq.filter(x => x.notice >= cut).forEach(x => { const b = by[x.t] = by[x.t] || { t: x.t, n: x.n, notices: 0, jobs: 0, states: new Set(), latest: x.notice }; b.notices++; b.jobs += x.jobs || 0; b.states.add(x.st); if (x.notice > b.latest) b.latest = x.notice; });
  return Object.values(by).map(b => ({ ...b, states: [...b.states].sort() })).sort((a, b) => b.jobs - a.jobs);
}
// keep a running history so states that drop old rows don't lose them
let prev = { notices: [] }; try { prev = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch {}
const keyOf = x => [x.t, x.st, x.notice, x.city, x.jobs].join('|');
const have = new Set(uniq.map(keyOf));
const merged = uniq.concat((prev.notices || []).filter(x => !have.has(keyOf(x)) && x.notice >= daysAgo(400))).sort((a, b) => b.notice.localeCompare(a.notice));
const firstSeen = Object.fromEntries((prev.notices || []).map(x => [keyOf(x), x.seen]));
merged.forEach(x => { x.seen = firstSeen[keyOf(x)] || iso(today); });
uniq.length = 0; merged.forEach(x => uniq.push(x));
const out = { asOf: iso(today), states: states.sort((a, b) => a.st.localeCompare(b.st)), notices: uniq, top30: roll(30), top90: roll(90), top365: roll(365) };
fs.writeFileSync(OUT, JSON.stringify(out));
console.log('states', states.map(s => `${s.st}:${s.ok ? s.rows + '/' + s.kept + '/' + s.newest : 'FAIL'}`).join(' '));
console.log('matched notices', uniq.length, 'companies 90d', out.top90.length);
console.log('sample', uniq.slice(0, 15).map(x => `${x.t}|${x.co}|${x.st}|${x.notice}|${x.jobs}`).join('\n'));
