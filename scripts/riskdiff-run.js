// What Changed? runner (browser, on a www.sec.gov tab). Needs scripts/risk-lib.js loaded first (window.RL).
// Sets window.__RD (riskdiff.json text) and window.__RC (riskcache.json text). Progress in window.__RP.
(async () => {
  const P = window.__RP = { stage: 'start', done: 0, total: 0, err: null, fail: [] };
  try {
    const LIMIT = window.__RLIMIT || 0; // test mode: only first N companies
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    let last = 0;
    async function sec(url, type) {
      for (let a = 0; a < 4; a++) {
        const wait = Math.max(0, last + 130 - Date.now()); last = Date.now() + wait; if (wait) await sleep(wait); // ~7 req/s max
        try { const r = await fetch(url); if (r.ok) return type === 'json' ? r.json() : r.text(); if (r.status === 404) return null; } catch (e) {}
        await sleep(1500 * (a + 1));
      }
      return null;
    }
    const raw = async f => { try { const r = await fetch('https://raw.githubusercontent.com/pshah019/ai-capital-web/main/' + f + '?' + Date.now()); return r.ok ? r.json() : null; } catch (e) { return null; } };
    P.stage = 'universe';
    const H = await raw('ret-holdings.json');
    const cache = (await raw('riskcache.json')) || {};
    const prevOut = window.__RPREV || (await raw('riskdiff.json')) || { companies: [] };
    if (window.__RCACHE) Object.assign(cache, window.__RCACHE);
    const ONLY = window.__RONLY ? new Set(window.__RONLY) : null;
    const prevBy = Object.fromEntries((prevOut.companies || []).map(c => [c.t, c]));
    const tk = await sec('https://www.sec.gov/files/company_tickers.json', 'json');
    const cikOf = {}; Object.values(tk).forEach(r => { cikOf[r.ticker.toUpperCase()] = r.cik_str; });
    // companies that moved to a new holding-company CIK with no 10-Ks yet: use the old filer
    const ALIAS = { XOM: 34088 };
    let uni = H.holdings.map(h => ({ t: h[0], n: h[1], w: h[2], sec: h[3], cik: ALIAS[h[0]] || cikOf[h[0].replace('.', '-')] || cikOf[h[0]] })).filter(x => x.cik);
    // one row per company (skip second share classes like GOOG vs GOOGL)
    const seen = new Set(); uni = uni.filter(x => { if (seen.has(x.cik)) return false; seen.add(x.cik); return true; });
    if (LIMIT) uni = uni.slice(0, LIMIT);
    if (ONLY) uni = uni.filter(x => ONLY.has(x.t));
    P.total = uni.length;
    const docUrl = (cik, acc, doc) => `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}/${doc}`;
    async function heads(cik, f) {
      if (cache[f.acc]) return cache[f.acc];
      const html = await sec(docUrl(cik, f.acc, f.doc), 'text'); if (!html) return null;
      const d = new DOMParser().parseFromString(html, 'text/html');
      const h = RL.headings(d, f.form);
      const v = { ok: h.ok && (f.form === '10-Q' ? true : h.heads.length >= 5), heads: h.heads, noChange: h.noChange };
      if (f.form === '10-K' && v.ok) cache[f.acc] = v;
      return v;
    }
    const out = [];
    P.stage = 'companies';
    for (const c of uni) {
      try {
        const sub = await sec(`https://data.sec.gov/submissions/CIK${String(c.cik).padStart(10, '0')}.json`, 'json');
        const r = sub && sub.filings && sub.filings.recent; if (!r) { P.fail.push(c.t + ':nosub'); P.done++; continue; }
        const F = []; for (let i = 0; i < r.form.length; i++) if (r.form[i] === '10-K' || r.form[i] === '10-Q') F.push({ form: r.form[i], date: r.filingDate[i], acc: r.accessionNumber[i], doc: r.primaryDocument[i] });
        let ks = F.filter(f => f.form === '10-K');
        // busy filers: older 10-Ks live in extra submission pages
        for (const pg of (sub.filings.files || [])) {
          if (ks.length >= 2) break;
          const more = await sec('https://data.sec.gov/submissions/' + pg.name, 'json'); if (!more) continue;
          for (let i = 0; i < more.form.length; i++) if (more.form[i] === '10-K') F.push({ form: '10-K', date: more.filingDate[i], acc: more.accessionNumber[i], doc: more.primaryDocument[i] });
          ks = F.filter(f => f.form === '10-K').sort((x, y) => y.date.localeCompare(x.date));
        }
        if (ks.length < 2) { P.fail.push(c.t + ':no2k'); P.done++; continue; }
        const k1 = ks[0], k0 = ks[1];
        const q = F.find(f => f.form === '10-Q' && f.date > k1.date);
        const p = prevBy[c.t];
        let entry;
        if (p && p.k && p.k.acc === k1.acc && (!q || (p.q && p.q.acc === q.acc))) { entry = p; }
        else {
          const h1 = await heads(c.cik, k1), h0 = await heads(c.cik, k0);
          if (!h1 || !h0 || !h1.ok || !h0.ok) { P.fail.push(c.t + ':parse'); P.done++; continue; }
          const df = RL.diff(h1.heads, h0.heads);
          entry = { t: c.t, n: c.n, sec: c.sec, w: c.w, cik: c.cik,
            k: { acc: k1.acc, date: k1.date, url: docUrl(c.cik, k1.acc, k1.doc), prevDate: k0.date, prevUrl: docUrl(c.cik, k0.acc, k0.doc), count: h1.heads.length, prevCount: h0.heads.length,
              added: df.added.map(h => [h, RL.tags(h)]), removed: df.removed.map(h => [h, RL.tags(h)]), reworded: df.reworded.filter(x => x[2].length).map(x => [x[0], x[2]]) } };
          if (q) {
            const hq = await heads(c.cik, q);
            if (hq && hq.ok) {
              let qa = [];
              if (!hq.noChange && hq.heads.length) qa = RL.diff(hq.heads, h1.heads).added;
              entry.q = { acc: q.acc, date: q.date, url: docUrl(c.cik, q.acc, q.doc), noChange: hq.noChange && !qa.length, added: qa.map(h => [h, RL.tags(h)]) };
            }
          }
        }
        out.push(entry);
      } catch (e) { P.fail.push(c.t + ':' + String(e).slice(0, 40)); }
      P.done++;
    }
    // retry mode: merge the redone companies back into the previous list
    if (ONLY) { const redone = new Set(out.map(e => e.t)); (prevOut.companies || []).forEach(e => { if (!redone.has(e.t)) out.push(e); }); out.sort((a, b) => (b.w || 0) - (a.w || 0)); }
    // keep only cache entries still in use (latest 10-Ks)
    const keep = new Set(out.map(e => e.k.acc)); Object.keys(cache).forEach(a => { if (!keep.has(a)) delete cache[a]; });
    const tagCount = {}; out.forEach(e => [...e.k.added, ...(e.q ? e.q.added : [])].forEach(([, tg]) => tg.forEach(t => { tagCount[t] = (tagCount[t] || 0) + 1; })));
    window.__RD = JSON.stringify({ asOf: new Date().toISOString().slice(0, 10), universe: 'S&P 500', count: out.length, tagCount, companies: out });
    window.__RC = JSON.stringify(cache);
    P.stage = 'done';
  } catch (e) { P.err = String(e); P.stage = 'error'; }
})();
