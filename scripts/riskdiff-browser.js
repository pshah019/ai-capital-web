// Risk factor extraction helpers (runs in the browser on sec.gov)
window.RL = (() => {
  const blockSel = 'p,div,td,li,h1,h2,h3,h4,h5,h6';
  const norm = s => s.replace(/ /g, ' ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
  // CSS classes that make text bold or italic (from <style> blocks), per document
  const clsCache = new WeakMap();
  function emphClasses(doc) {
    if (clsCache.has(doc)) return clsCache.get(doc);
    const set = new Set();
    doc.querySelectorAll('style').forEach(st => {
      const css = st.textContent || '';
      const re = /([^{}]+)\{([^}]*)\}/g; let m;
      while ((m = re.exec(css))) {
        const body = m[2].toLowerCase().replace(/\s/g, '');
        if (/font-weight:(bold|[6-9]00)/.test(body) || /font-style:italic/.test(body))
          m[1].split(',').forEach(sel => { const c = sel.trim().match(/\.([\w-]+)$/); if (c) set.add(c[1]); });
      }
    });
    clsCache.set(doc, set); return set;
  }
  function isEmph(el) {
    // walk up to the block: is this text bold or italic?
    const cls = emphClasses(el.ownerDocument);
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const t = e.tagName;
      if (t === 'B' || t === 'STRONG' || t === 'I' || t === 'EM') return true;
      if (cls.size && e.classList && [...e.classList].some(c => cls.has(c))) return true;
      const st = (e.getAttribute('style') || '').toLowerCase().replace(/\s/g, '');
      if (/font-weight:(bold|[6-9]00)/.test(st) || /font-style:italic/.test(st)) return true;
      if (/^(P|DIV|TD|LI)$/.test(t)) break;
    }
    return false;
  }
  // leading bold/italic run of a block (for "**Heading.** Body text..." style)
  function leadEmph(block) {
    let out = '';
    const w = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let n; while ((n = w.nextNode())) { const v = n.nodeValue; if (!v.replace(/\s/g, '')) { out += v; continue; } if (isEmph(n.parentElement)) out += v; else break; }
    return norm(out);
  }
  function emphShare(block) {
    let tot = 0, emph = 0;
    const w = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let n; while ((n = w.nextNode())) { const L = n.nodeValue.replace(/\s/g, '').length; if (!L) continue; tot += L; if (isEmph(n.parentElement)) emph += L; }
    return tot ? emph / tot : 0;
  }
  // find the Item 1A section in a 10-K (or Part II Item 1A in a 10-Q)
  function section(doc, form) {
    const blocks = [...doc.body.querySelectorAll(blockSel)].filter(b => !b.querySelector(blockSel));
    const txt = blocks.map(b => norm(b.textContent));
    const startRe = /^item\s*1a\.?\s*[\-–—:.]?\s*risk\s*factors\.?$/i;
    const endRe = form === '10-Q'
      ? /^item\s*(2|3|4|5|6)\.?\s*[\-–—:.]?\s*(unregistered|defaults|mine|other|exhibits)/i
      : /^item\s*(1b|1c|2)\.?\s*[\-–—:.]?\s*(unresolved|cybersecurity|properties)/i;
    let best = null;
    for (let i = 0; i < txt.length; i++) {
      if (!startRe.test(txt[i]) && !/^risk\s*factors$/i.test(txt[i]) ) continue;
      if (!startRe.test(txt[i]) && !(i > 0 && /^item\s*1a\.?$/i.test(txt[i - 1]))) continue;
      let j = i + 1; while (j < txt.length && !endRe.test(txt[j]) && !(/^item\s*(1b|1c|2)\.?$/i.test(txt[j]))) j++;
      const len = txt.slice(i + 1, j).join(' ').length;
      if (!best || len > best.len) best = { i, j, len };
    }
    if ((!best || best.len < 5000) && form !== '10-Q') {
      // fallback for non-standard layouts (e.g. "Risk Factors" without an Item 1A label)
      const end2 = /^(item\s*\d|unresolved staff comments|properties|cybersecurity|legal proceedings|market for (the )?(registrant|company)|management'?s discussion|quantitative and qualitative|financial statements and supplementary)/i;
      for (let i = 0; i < txt.length; i++) {
        if (!/^risk factors\.?$/i.test(txt[i])) continue;
        let j = i + 1; while (j < txt.length && !end2.test(txt[j])) j++;
        const len = txt.slice(i + 1, j).join(' ').length;
        if (len > 15000 && (!best || len > best.len)) best = { i, j, len };
      }
    }
    if (!best) return null;
    return { blocks: blocks.slice(best.i + 1, best.j), text: txt.slice(best.i + 1, best.j) };
  }
  function headings(doc, form) {
    const sec = section(doc, form);
    if (!sec) return { ok: false, heads: [], noChange: false, len: 0 };
    const heads = [];
    const strip = x => x.replace(/^[\u2022\u25cf\u25aa\u25a0\u25e6\u00b7\u2013\u2014*\-\s]+/, '').trim();
    sec.blocks.forEach((b, k) => {
      const t = strip(sec.text[k]);
      if (t.length < 45) return;
      if (/^(table of contents|\d+)$/i.test(t)) return;
      if (t.length <= 600 && emphShare(b) >= 0.8) heads.push(t);
      else { const L = strip(leadEmph(b)); if (L.length >= 45 && L.length <= 600 && (/[.:]$/.test(L) || L.split(' ').length >= 7)) heads.push(L.replace(/[:]$/, '.')); }
    });
    const all = sec.text.join(' ');
    const noChange = form === '10-Q' && /no material changes?/i.test(all.slice(0, 1500));
    const clean = heads.filter(h => /^[A-Z"'(0-9]/.test(h) && !/not presently known|currently (believe|deem)s? (to be )?immaterial|should carefully consider|the following (risk|discussion)/i.test(h));
    return { ok: true, heads: [...new Set(clean)], noChange, len: all.length };
  }
  const words = s => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(' ').filter(w => w.length > 2));
  function sim(a, b) { const A = words(a), B = words(b); let i = 0; A.forEach(w => { if (B.has(w)) i++; }); return i / (A.size + B.size - i || 1); }
  function cont(a, b) { const A = words(a), B = words(b); let i = 0; A.forEach(w => { if (B.has(w)) i++; }); return i / (Math.min(A.size, B.size) || 1); }
  const TOPICS = [['tariff', /tariff|trade (war|polic|restriction|dispute)/i], ['China', /china|chinese|taiwan|hong kong/i], ['AI', /artificial intelligence|\bai\b|generative|machine learning/i], ['cyber', /cyber|ransomware|hack|breach|unauthorized access/i], ['interest rates', /interest rate/i], ['inflation', /inflation/i], ['recession', /recession|downturn|economic slowdown/i], ['regulation', /regulat|legislat|government (action|policy)/i], ['antitrust', /antitrust|competition law|digital markets act/i], ['lawsuits', /litigation|legal proceeding|lawsuit|investigation/i], ['supply chain', /supply chain|supplier|component shortage|manufactur/i], ['climate', /climate|weather|natural disaster|wildfire/i], ['workers', /labor|union|workforce|employee|talent/i], ['debt', /indebtedness|\bdebt\b|credit rating|borrow/i], ['war', /war\b|conflict|ukraine|russia|israel|middle east|geopolitic/i], ['sanctions/export', /sanction|export control/i], ['taxes', /\btax/i], ['crypto', /crypto|bitcoin|digital asset/i], ['energy', /energy|electricity|power (supply|grid)/i], ['privacy', /privacy|personal (data|information)/i], ['immigration', /immigration|visa/i], ['customers', /customer concentration|significant customer|largest customer/i], ['shutdown', /government shutdown/i]];
  const tags = s => TOPICS.filter(([, re]) => re.test(s)).map(([k]) => k);
  function newTerms(nw, old) { return TOPICS.filter(([, re]) => re.test(nw) && !re.test(old)).map(([k]) => k); }
  function diff(newH, oldH) {
    let added = [], removed = [];
    const reworded = [];
    const usedOld = new Set(), usedNew = new Set();
    // pass 1: near-identical or clearly the same risk (Jaccard)
    newH.forEach((h, i) => {
      let bi = -1, bs = 0; oldH.forEach((o, k) => { if (usedOld.has(k)) return; const s = sim(h, o); if (s > bs) { bs = s; bi = k; } });
      if (bs >= 0.85) { usedOld.add(bi); usedNew.add(i); }
      else if (bs >= 0.5) { usedOld.add(bi); usedNew.add(i); const nt = newTerms(h, oldH[bi]); reworded.push([h, oldH[bi], nt]); }
    });
    // pass 2: leftovers that mostly overlap = expanded/reworded
    newH.forEach((h, i) => {
      if (usedNew.has(i)) return;
      let bi = -1, bs = 0; oldH.forEach((o, k) => { if (usedOld.has(k)) return; const s = cont(h, o); if (s > bs) { bs = s; bi = k; } });
      if (bs >= 0.55) { usedOld.add(bi); usedNew.add(i); reworded.push([h, oldH[bi], newTerms(h, oldH[bi])]); }
    });
    added = newH.filter((h, i) => !usedNew.has(i));
    removed = oldH.filter((o, k) => !usedOld.has(k));
    return { added, removed, reworded };
  }
  return { headings, diff, sim, section, tags };
})();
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
