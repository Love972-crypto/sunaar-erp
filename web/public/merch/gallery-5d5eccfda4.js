/* Merch norms (ERP) — the Stock photos and What is sold views.  Generated into web/public/merch by
 * tools/merch-norms/export-erp.mjs; loaded by the page's loader only when one of these views is
 * opened (the Norms view never loads it).
 *
 *   data    GET /api/stock/merch/catalog: every piece still in stock (none that is sold), and a year of sold pieces
 *           (backend merchNorms/build.js catalogOf), once per page open.
 *   photos  GET /api/stock/merch/photo/thumb|full/<tag>, fetched with the ERP sign-in (window.fetch
 *           is the loader's, which adds it) only when a card comes near the screen; a few at a time.
 *   filters as on the live stock site: search, Showroom, Collection, Category, Product, Weight, MFG,
 *           Design; Sold also has the period (7 days, 30 days, 3 months, 1 year; ends on the stock date)
 *           or its own From – To dates inside the year of sales.
 */
(() => {
  'use strict';
  const API = '/api/stock/merch';
  const PAGE = 60;
  const WEIGHTS = [
    { key: '0-2', min: 0, max: 2 }, { key: '2-5', min: 2, max: 5 }, { key: '5-10', min: 5, max: 10 },
    { key: '10-20', min: 10, max: 20 }, { key: '20-50', min: 20, max: 50 }, { key: '50+', min: 50, max: Infinity },
  ];
  const PERIODS = [{ key: '7', label: '7 days', days: 7 }, { key: '30', label: '30 days', days: 30 },
    { key: '90', label: '3 months', days: 91 }, { key: '365', label: '1 year', days: 365 }];
  /* Sold pieces whose tag had no code yet (before the re-coding) come under the category "No code";
     sold pieces never seen in a stock snapshot (no name known) under "No name". */
  const FACETS = [
    { key: 'branch', title: 'Showroom', chips: true },
    { key: 'collection', title: 'Collection', chips: true },
    { key: 'category', title: 'Category' },
    { key: 'product', title: 'Product' },
    { key: 'weight', title: 'Weight (net g)', chips: true },
    { key: 'mfg', title: 'MFG type' },
    { key: 'design', title: 'Design' },
    { key: 'vendor', title: 'Vendor', sold: true },
    { key: 'weekday', title: 'Day of week', chips: true, sold: true },
  ];
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /* Excel + CSV of the same rows (download.js); rows may be a function, read on click. */
  const dl = (base, rows, opts) => (window.MerchDL ? window.MerchDL.pair(base, rows, opts) : null);
  const tableOut = (t) => (window.MerchDL ? window.MerchDL.tableRows(t) : []);
  /* Tiles (.ma-kpi) as rows: label, value (a number when it is one), the lines under it. */
  const kpiRows = (box) => [['Measure', 'Value', 'Detail'], ...[...box.querySelectorAll('.ma-kpi')].map((k) => {
    const v = (k.querySelector('.ma-kpi-val') || {}).textContent || '', n = Number(v.replace(/[,\s]/g, '').replace(/[a-z₹]+$/i, ''));
    const sub = [...k.querySelectorAll('.ma-kpi-cmp, .ma-kpi-sub')].map((x) => x.textContent.trim()).join(' · ');
    return [(k.querySelector('.ma-kpi-label') || {}).textContent || '', v !== '' && Number.isFinite(n) && !/%$/.test(v) ? n : v, sub];
  })];
  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'text') n.textContent = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) n.append(k.nodeType ? k : String(k));
    return n;
  };
  const g3 = (v) => (v == null || !Number.isFinite(v) ? '—' : v.toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 3 }));
  const nf = (v) => Number(v || 0).toLocaleString('en-IN');
  const ymd = (d) => d.toISOString().slice(0, 10);
  const daysBack = (to, n) => { const [y, m, d] = to.split('-').map(Number); return ymd(new Date(Date.UTC(y, m - 1, d - n + 1))); };
  const weightKey = (nw) => { const a = Math.abs(nw ?? -1); const w = WEIGHTS.find((x) => a >= x.min && a < x.max); return w ? w.key : 'NA'; };

  /* One API read (window.fetch is the loader's: it adds the sign-in and the date). → { status, ok, blob }
     On the laptop (Vite proxy) a body sometimes never signals its end although every byte has come.
     So the body is read piece by piece; when nothing comes for 0.5 s it is taken as complete if it is:
     all of Content-Length (not gzip), or JSON that parses. Nothing new for `stallMs` and not complete:
     the read is cut and sent again (5 tries). Headers get 25 s (a photo's first read opens the server
     session). */
  const get = (url, { stallMs = 2000, attempt = 1 } = {}) => {
    const ac = new AbortController();
    const head = setTimeout(() => ac.abort(), 25000);
    return window.fetch(url, { signal: ac.signal }).then(async (r) => {
      clearTimeout(head);
      const type = r.headers.get('Content-Type') || '';
      const len = Number(r.headers.get('Content-Length')) || 0, upTo = Number(r.headers.get('X-Json-Bytes')) || 0;
      const gzip = /gzip|br|deflate/.test(r.headers.get('Content-Encoding') || '');
      const reader = r.body.getReader(), parts = [];
      let bytes = 0, quiet = 0, pending = null;
      const whole = async () => {
        if (!gzip && len && bytes >= len) return true;
        if (/json/.test(type)) { try { JSON.parse(await new Blob(parts).text()); return true; } catch { return false; } }
        return false;
      };
      for (;;) {
        pending ??= reader.read();   // one read at a time: a read still waiting is kept, not lost
        const x = await Promise.race([pending, new Promise((res) => setTimeout(() => res(null), 500))]);
        if (x) pending = null;
        if (x && x.done) break;
        if (x) { parts.push(x.value); bytes += x.value.length; quiet = 0; if (upTo && bytes >= upTo) { reader.cancel().catch(() => {}); break; } continue; }
        if (bytes && await whole()) { reader.cancel().catch(() => {}); break; }
        quiet += 500;
        if (quiet >= stallMs) { ac.abort(); throw Object.assign(new Error('The answer stopped coming.'), { name: 'AbortError' }); }
      }
      return { status: r.status, ok: r.ok, blob: new Blob(parts, { type }) };
    }).catch((e) => {
      clearTimeout(head);
      if (e && e.name === 'AbortError' && attempt < 5) console.warn('merch: read stalled, try ' + (attempt + 1) + ': ' + url);
      if (e && e.name === 'AbortError' && attempt < 5) return get(url, { stallMs, attempt: attempt + 1 });
      throw e;
    });
  };

  /* ── data ──────────────────────────────────────────────────────────── */
  let catalog = null, loading = null;
  const loadCatalog = () => loading ??= get(API + '/catalog').then(async (r) => {
    let body = {};
    try { body = JSON.parse(await r.blob.text()); } catch { /* not JSON */ }
    if (!r.ok) throw new Error((body.error && body.error.message) || body.message || ('Error ' + r.status));
    const S = body.strings, cols = body.collections;
    const stock = body.stock.map((x) => ({ collection: cols[x[0]].title, tag: x[1], branch: S[x[2]], category: S[x[3]] || '—',
      product: S[x[4]], mfg: S[x[5]], design: S[x[6]], size: S[x[7]], nw: x[8], qty: 1, noCode: x[9] === 0 }));
    const sold = body.sold.map((x) => ({ collection: cols[x[0]].title, date: S[x[1]], tag: x[2], branch: S[x[3]], qty: x[4], nw: x[5],
      category: S[x[6]] || '—', product: S[x[7]], mfg: S[x[8]], design: S[x[9]], size: S[x[10]], noCode: x[11] === 0, noName: x[11] === 2,
      vendor: ((x[12] != null && S[x[12]]) || 'Unknown').trim().toUpperCase(), weekday: DAYS[new Date(S[x[1]] + 'T00:00:00Z').getUTCDay()] }));
    for (const it of [...stock, ...sold]) {
      it.weight = weightKey(it.nw);
      it.text = [it.tag, it.product, it.category, it.mfg, it.design, it.size, it.branch, it.vendor || ''].join(' ').toLowerCase();
    }
    /* Pieces in stock per vendor, sums only (no tag carries its vendor to the page). */
    const vendorStock = (body.vendorStock || []).map((x) => ({ collection: cols[x[0]].title, vendor: S[x[1]] || 'UNKNOWN', branch: S[x[2]], category: S[x[3]] || '—', pcs: x[4], nw: x[5] }));
    catalog = { from: body.from, to: body.to, stockDate: body.stockDate, stock, sold, vendorStock };
    return catalog;
  }).catch((e) => { loading = null; throw e; });

  /* ── photos: only near the screen, a few at a time, with the sign-in ─ */
  const photoUrls = new Map();   // tag → object URL | null (no photo)
  const queue = [];
  let running = 0;
  const MAX_PHOTO_CALLS = 6;
  const pump = () => {
    while (running < MAX_PHOTO_CALLS && queue.length) {
      const job = queue.shift();
      if (!job.img.isConnected) { job.done(); continue; }
      running += 1;
      get(`${API}/photo/thumb/${encodeURIComponent(job.tag)}`)
        .then((r) => (r.ok && r.blob.size ? r.blob : null))
        .then((b) => { const u = b ? URL.createObjectURL(b) : null; photoUrls.set(job.tag, u); return u; })
        .catch(() => null)
        .then((u) => { showPhoto(job.img, u); job.done(); running -= 1; pump(); });
    }
  };
  const showPhoto = (img, url) => {
    const box = img.parentElement;
    if (url) { img.src = url; box.classList.remove('is-loading'); }
    else { box.classList.remove('is-loading'); box.classList.add('is-none'); img.remove(); }
  };
  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      seen.unobserve(e.target);
      const img = e.target, tag = img.dataset.tag;
      if (photoUrls.has(tag)) { showPhoto(img, photoUrls.get(tag)); continue; }
      queue.push({ tag, img, done: () => {} });
    }
    pump();
  }, { rootMargin: '400px 0px' });

  /* ── state ─────────────────────────────────────────────────────────── */
  const fresh = () => ({ q: '', sort: 'tag', shown: PAGE, period: '30', from: '', to: '', metric: 'pcs', anaOpen: true, what: 'category', open: {}, vsort: { key: 'pcs', dir: -1 }, cmp: 'prev', cmpFrom: '', cmpTo: '', moves: 'vendor', sel: Object.fromEntries(FACETS.map((f) => [f.key, new Set()])) });
  const state = { view: 'photos', photos: fresh(), sold: { ...fresh(), sort: 'date' } };
  let host = null, ui = null;

  /* First day of the picked period; never before the first day of the year of sales the API sent. */
  const clampDay = (d) => (catalog.from && d < catalog.from ? catalog.from : d > catalog.to ? catalog.to : d);
  /* Custom dates (From – To) win over the period chips; a blank side means the year's first / last day. */
  const soldFrom = () => {
    const s = state.sold;
    if (s.period === 'custom') return clampDay(s.from || catalog.from || catalog.to);
    const d = daysBack(catalog.to, PERIODS.find((p) => p.key === s.period).days); return catalog.from && d < catalog.from ? catalog.from : d;
  };
  const soldTo = () => (state.sold.period === 'custom' && state.sold.to ? clampDay(state.sold.to) : catalog.to);
  const listOf = (view) => {
    if (view === 'photos') return catalog.stock;
    const from = soldFrom(), to = soldTo();
    return catalog.sold.filter((x) => x.date >= from && x.date <= to);
  };
  const passes = (it, st, skip) => {
    if (st.q && !st.q.split(/\s+/).every((w) => it.text.includes(w))) return false;
    for (const f of FACETS) {
      if (f.key === skip) continue;
      const sel = st.sel[f.key];
      if (sel.size && !sel.has(it[f.key] || 'NA')) return false;
    }
    return true;
  };
  const SORTS = {
    tag: (a, b) => (a.tag.length - b.tag.length) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0),
    'weight-desc': (a, b) => Math.abs(b.nw ?? 0) - Math.abs(a.nw ?? 0),
    'weight-asc': (a, b) => Math.abs(a.nw ?? 0) - Math.abs(b.nw ?? 0),
    date: (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0),
  };

  /* ── render ────────────────────────────────────────────────────────── */
  function build() {
    host.innerHTML = '';
    const q = el('input', { type: 'search', placeholder: 'Search tag ID, product, category, MFG or design', autocomplete: 'off' });
    const sort = el('select', { 'aria-label': 'Sort' });
    const period = el('div', { class: 'mg-chips mg-period', role: 'group', 'aria-label': 'Sold in' });
    const summary = el('p', { class: 'mg-summary' });
    const analysis = el('section', { class: 'ma', 'aria-label': 'Sales analysis' });
    const facets = el('div', { class: 'mg-facets' });
    const grid = el('div', { class: 'mg-grid' });
    const more = el('button', { class: 'mg-more', type: 'button', onclick: () => { st().shown += PAGE; renderGrid(false); } }, 'Show more');
    /* Excel / CSV: every line the filters show (not only the cards on screen). Stock: no vendor. */
    const listDl = dl(() => (state.view === 'sold' ? `sold-${soldFrom()}-to-${soldTo()}` : `stock-pieces-${catalog.stockDate}`), () => {
      const s = st(), sold = state.view === 'sold', hits = listOf(state.view).filter((it) => passes(it, s)).sort(SORTS[s.sort] || SORTS.tag);
      const head = sold ? ['Sale date', 'Day', 'Tag ID', 'Showroom', 'Qty', 'Net g', 'Collection', 'Category', 'Product', 'MFG', 'Design', 'Size', 'Vendor']
        : ['Tag ID', 'Showroom', 'Net g', 'Collection', 'Category', 'Product', 'MFG', 'Design', 'Size'];
      const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? v : Number(v));
      const rows = hits.map((it) => (sold ? [it.date, it.weekday, it.tag, it.branch, num(it.qty), num(it.nw), it.collection, it.category, it.product, it.mfg, it.design, it.size, it.vendor]
        : [it.tag, it.branch, num(it.nw), it.collection, it.category, it.product, it.mfg, it.design, it.size]));
      return [head, ...rows];
    });
    if (listDl) listDl.classList.add('mg-dl');
    const clear = el('button', { class: 'mg-link', type: 'button', onclick: () => {
      const s = st(); s.q = ''; q.value = ''; for (const set of Object.values(s.sel)) set.clear(); s.shown = PAGE; render();
    } }, 'Clear all');
    let t = 0;
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { st().q = q.value.trim().toLowerCase(); st().shown = PAGE; render(); }, 250); });
    sort.addEventListener('change', () => { st().sort = sort.value; st().shown = PAGE; renderGrid(false); });
    host.append(
      el('div', { class: 'mg-top' }, el('div', { class: 'mg-search' }, q), period, sort, listDl),
      el('div', { class: 'mg-body' },
        el('aside', { class: 'mg-side' }, el('div', { class: 'mg-side-head' },
          el('button', { type: 'button', class: 'mg-side-toggle', 'aria-expanded': 'false', onclick: (e) => {
            const side = e.currentTarget.closest('.mg-side'); side.classList.toggle('is-open');
            e.currentTarget.setAttribute('aria-expanded', String(side.classList.contains('is-open'))); } }, el('h2', { text: 'Filters' })), clear), facets),
        el('main', { class: 'mg-main' }, analysis, summary, grid, more)),
    );
    ui = { q, sort, period, summary, analysis, facets, grid, more };
    new IntersectionObserver((e) => { if (e[0].isIntersecting && !ui.more.hidden) ui.more.click(); }, { rootMargin: '600px 0px' }).observe(more);
  }
  const st = () => state[state.view];

  function render() {
    const s = st(), sold = state.view === 'sold';
    ui.q.value = s.q;
    ui.sort.innerHTML = '';
    for (const [k, label] of [...(sold ? [['date', 'Sale date: newest']] : []), ['tag', 'Tag ID'], ['weight-desc', 'Weight: high → low'], ['weight-asc', 'Weight: low → high']]) {
      ui.sort.append(el('option', { value: k, selected: s.sort === k }, label));
    }
    ui.period.hidden = !sold;
    ui.period.innerHTML = '';
    if (sold) {
      ui.period.append(el('span', { class: 'mg-chips-label', text: 'Sold in' }));
      for (const p of PERIODS) ui.period.append(el('button', { type: 'button', class: 'mg-chip' + (s.period === p.key ? ' is-on' : ''),
        onclick: () => { s.period = p.key; s.from = ''; s.to = ''; s.shown = PAGE; render(); } }, p.label));
      /* Own dates: any day inside the year of sales that ends on the stock date (an older day: pick an
         older stock date in the bar). Picking one switches to these dates. */
      const day = (key, label) => {
        const input = el('input', { type: 'date', 'aria-label': label, min: catalog.from || '', max: catalog.to,
          value: s.period === 'custom' ? (key === 'from' ? soldFrom() : soldTo()) : '' });
        input.addEventListener('change', () => {
          if (s.period !== 'custom') { s.from = ''; s.to = ''; }
          s[key] = input.value; s.period = 'custom';
          if (s.from && s.to && s.from > s.to) { if (key === 'from') s.to = s.from; else s.from = s.to; }  // keep the day just picked
          s.shown = PAGE; render();
        });
        return el('label', { class: 'mg-day' + (s.period === 'custom' ? ' is-on' : '') }, el('span', { text: label }), input);
      };
      ui.period.append(el('span', { class: 'mg-days' }, day('from', 'From'), day('to', 'To')));
      /* Compare with: none, the days just before, the same days last year, or own dates. */
      const cmpRow = el('span', { class: 'mg-cmp' }, el('span', { class: 'mg-chips-label', text: 'Compare with' }),
        ...CMPS.map(([k, label]) => el('button', { type: 'button', class: 'mg-chip' + (s.cmp === k ? ' is-on' : ''), 'aria-pressed': String(s.cmp === k),
          onclick: () => { s.cmp = k; render(); } }, label)));
      if (s.cmp === 'custom') {
        const r = cmpRange(s, soldFrom(), soldTo());
        const cday = (key, label) => {
          const input = el('input', { type: 'date', 'aria-label': 'Compare ' + label, max: catalog.to, value: key === 'cmpFrom' ? r.from : r.to });
          input.addEventListener('change', () => { s.cmpFrom = s.cmpFrom || r.from; s.cmpTo = s.cmpTo || r.to; s[key] = input.value; render(); });
          return el('label', { class: 'mg-day is-on' }, el('span', { text: label }), input);
        };
        cmpRow.append(el('span', { class: 'mg-days' }, cday('cmpFrom', 'From'), cday('cmpTo', 'To')));
      }
      ui.period.append(cmpRow);
    }
    const list = listOf(state.view);
    /* Facets: counts with every other filter applied (as on the live stock site). */
    ui.facets.innerHTML = '';
    for (const f of FACETS) {
      if (f.sold && !sold) continue;
      const counts = new Map();
      for (const it of list) if (passes(it, s, f.key)) { const v = it[f.key] || 'NA'; counts.set(v, (counts.get(v) || 0) + 1); }
      for (const v of s.sel[f.key]) if (!counts.has(v)) counts.set(v, 0);
      const values = f.key === 'weight' ? [...WEIGHTS.map((w) => w.key), 'NA'].filter((k) => counts.has(k))
        : f.key === 'weekday' ? WEEK.filter((k) => counts.has(k))
        : [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || String(a).localeCompare(String(b)));
      if (!values.length) continue;
      const box = el('div', { class: f.chips ? 'mg-chips' : 'mg-checks' });
      for (const v of values) {
        const on = s.sel[f.key].has(v);
        const toggle = () => { if (on) s.sel[f.key].delete(v); else s.sel[f.key].add(v); s.shown = PAGE; render(); };
        const label = f.key === 'weight' ? (v === 'NA' ? 'No weight' : v + ' g') : v;
        box.append(f.chips
          ? el('button', { type: 'button', class: 'mg-chip' + (on ? ' is-on' : ''), onclick: toggle }, label, el('small', { text: nf(counts.get(v)) }))
          : el('label', { class: 'mg-check' }, el('input', { type: 'checkbox', checked: on, onchange: toggle }), el('span', { text: label }), el('small', { text: nf(counts.get(v)) })));
      }
      ui.facets.append(el('section', { class: 'mg-group' }, el('h3', { text: f.title + (s.sel[f.key].size ? ` · ${s.sel[f.key].size}` : '') }), box));
    }
    renderGrid(true);
  }

  /* withAnalysis: the filters changed (not only the sort or "Show more"), so the Analysis is made again. */
  function renderGrid(withAnalysis = false) {
    const s = st(), sold = state.view === 'sold';
    const hits = listOf(state.view).filter((it) => passes(it, s));
    if (withAnalysis || !sold) renderAnalysis(sold ? hits : null);
    hits.sort(SORTS[s.sort] || SORTS.tag);
    const pcs = hits.reduce((n, it) => n + (it.qty || 0), 0);
    const nw = hits.reduce((n, it) => n + (it.nw || 0), 0);
    const window_ = sold ? ` · sold ${soldFrom()} → ${soldTo()}` : ` · stock ${catalog.stockDate}`;
    ui.summary.textContent = `${nf(hits.length)} ${sold ? 'sale lines' : 'pieces'}${sold ? ` (${nf(pcs)} pcs net)` : ''} · ${g3(nw)} net g${window_}`;
    for (const img of ui.grid.querySelectorAll('img[data-tag]')) seen.unobserve(img);
    queue.length = 0;
    ui.grid.innerHTML = '';
    const page = hits.slice(0, s.shown);
    for (const it of page) ui.grid.append(card(it, sold));
    if (!hits.length) ui.grid.append(el('p', { class: 'mg-empty', text: 'Nothing matches these filters.' }));
    ui.more.hidden = hits.length <= s.shown;
    ui.more.textContent = `Show more (${nf(hits.length - s.shown)} left)`;
  }

  /* ── What is sold: Analysis ─────────────────────────────────────────
     Made from the same lines as the cards: the period / From – To dates, every filter and the search.
     Pieces are net (a return is −1) and net g follows the sign. Clicking a bar or a row filters by it. */
  const SVGNS = 'http://www.w3.org/2000/svg';
  const sv = (tag, attrs, ...kids) => {
    const n = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) n.setAttribute(k, v);
    for (const k of kids) if (k != null) n.append(k.nodeType ? k : document.createTextNode(String(k)));
    return n;
  };
  const dayNo = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;
  const plusDays = (d, n) => ymd(new Date((dayNo(d) + n) * 864e5));
  const dayLabel = (d) => `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}`;
  const monthLabel = (d) => `${MON[+d.slice(5, 7) - 1]} ${d.slice(2, 4)}`;
  const g1 = (v) => (Number.isFinite(v) ? v.toLocaleString('en-IN', { maximumFractionDigits: 1 }) : '—');
  const niceMax = (v) => { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)); const m = v / p; return ([1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => m <= s)) * p; };
  const metricOf = (s) => (s.metric === 'g' ? (b) => b.g : (b) => b.pcs);
  const fmtMetric = (s, v) => (s.metric === 'g' ? g1(v) + ' g' : nf(v) + ' pcs');
  /* A sale line, or a summed line of older sales (lines, ret given). */
  const add = (b, it) => { const q = it.qty || 0; b.lines += it.lines ?? 1; b.pcs += q; b.g += it.nw || 0; b.ret += it.ret ?? (q < 0 ? -q : 0); };
  const blankSum = (extra) => ({ lines: 0, pcs: 0, g: 0, ret: 0, ...extra });

  /* Count-up of the headline numbers, from what they showed last. */
  const lastKpi = {};
  const countTo = (node, key, to, fmt) => {
    const from = lastKpi[key] ?? 0; lastKpi[key] = to;
    if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) { node.textContent = fmt(to); return; }
    const t0 = performance.now(), ms = 450;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms), e = 1 - (1 - k) ** 3;
      node.textContent = fmt(from + (to - from) * e);
      if (k < 1 && node.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  /* One floating tip for every chart and row. */
  let tip = null;
  const showTip = (e, lines) => {
    tip ??= document.body.appendChild(el('div', { class: 'ma-tip', role: 'tooltip' }));
    tip.replaceChildren(...lines.map((l, i) => el(i ? 'div' : 'b', { text: l })));
    tip.hidden = false;
    const r = tip.getBoundingClientRect(), x = Math.min(e.clientX + 14, innerWidth - r.width - 8), y = e.clientY - r.height - 12;
    tip.style.left = Math.max(8, x) + 'px'; tip.style.top = (y < 8 ? e.clientY + 18 : y) + 'px';
  };
  const hideTip = () => { if (tip) tip.hidden = true; };

  /* Day / week / month buckets over the window (a day each up to 62 days, then weeks, then months). */
  function buckets(from, to, force) {
    const n = dayNo(to) - dayNo(from) + 1;
    const unit = force || (n <= 62 ? 'day' : n <= 200 ? 'week' : 'month');
    const out = [], of = new Map();
    for (let d = from; d <= to; d = plusDays(d, 1)) {
      const key = unit === 'day' ? d : unit === 'week' ? Math.floor((dayNo(d) - dayNo(from)) / 7) : d.slice(0, 7);
      let b = out[out.length - 1];
      if (!b || b.key !== key) { b = blankSum({ key, start: d, end: d }); out.push(b); }
      b.end = d; of.set(d, b);
    }
    return { unit, out, of };
  }

  /* A column chart (one series, one hue): rounded tops on the baseline, a hover tip and a click per column. */
  /* ghost: the compare period's items, matched by position, drawn as a thin line with dots. */
  function columns({ items, value, xLabel, tipOf, onPick, isOn, W = 720, H = 190, every = 1, ghost = null }) {
    const L = 46, R = 6, T = 10, B = 24, pw = W - L - R, ph = H - T - B;
    const max = niceMax(Math.max(0, ...items.map(value), ...(ghost || []).slice(0, items.length).map(value)));
    const bw = pw / Math.max(1, items.length), gap = Math.min(2, bw * 0.25);
    const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ma-svg', role: 'img' });
    for (const f of [0, 0.5, 1]) {
      const y = T + ph - ph * f;
      svg.append(sv('line', { x1: L, x2: W - R, y1: y, y2: y, class: f ? 'ma-grid' : 'ma-base' }),
        sv('text', { x: L - 6, y: y + 4, class: 'ma-axis', 'text-anchor': 'end' }, f ? g1(max * f) : '0'));
    }
    const anyOn = items.some((it) => isOn && isOn(it));
    items.forEach((it, i) => {
      const v = Math.max(0, value(it)), h = ph * v / max, x = L + i * bw + gap / 2, w = Math.max(1, bw - gap), y = T + ph - h;
      const r = Math.min(4, w / 2, h);
      const on = isOn && isOn(it);
      const g = sv('g', { class: 'ma-col' + (on ? ' is-on' : anyOn ? ' is-dim' : '') });
      if (h > 0) g.append(sv('path', { class: 'ma-colbar', style: `animation-delay:${Math.min(i * 8, 240)}ms`,
        d: `M${x},${T + ph}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${T + ph}Z` }));
      const hit = sv('rect', { x: L + i * bw, y: T, width: bw, height: ph, class: 'ma-hit' });
      hit.addEventListener('mousemove', (e) => { g.classList.add('is-hover'); showTip(e, tipOf(it)); });
      hit.addEventListener('mouseleave', () => { g.classList.remove('is-hover'); hideTip(); });
      if (onPick) hit.addEventListener('click', () => { hideTip(); onPick(it); });
      g.append(hit);
      if (i % every === 0 || i === items.length - 1 && items.length <= 14)
        g.append(sv('text', { x: L + i * bw + bw / 2, y: H - 7, class: 'ma-axis', 'text-anchor': 'middle' }, xLabel(it)));
      svg.append(g);
    });
    if (ghost && ghost.length) {
      const pts = ghost.slice(0, items.length).map((it, i) => [L + i * bw + bw / 2, T + ph - ph * Math.max(0, value(it)) / max]);
      const line = sv('g', { class: 'ma-ghost', 'aria-hidden': 'true' },
        sv('path', { d: pts.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(1) + ',' + y.toFixed(1)).join('') }),
        ...(pts.length <= 62 ? pts.map(([x, y]) => sv('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: 2.5 })) : []));
      svg.append(line);
    }
    return svg;
  }

  /* A ranked list: name, bar, value, share. Clicking a row turns that filter on or off. */
  function ranking(s, hits, { key, title, head, cmp }) {
    const m = new Map();
    for (const it of hits) { const k = it[key] || 'NA'; let b = m.get(k); if (!b) m.set(k, b = blankSum({ name: k })); add(b, it); }
    const val = metricOf(s), rows = [...m.values()].sort((a, b) => val(b) - val(a) || b.lines - a.lines);
    const prev = cmpHas(cmp, key) ? sumBy(cmp.hits, key) : null;
    const total = rows.reduce((n, b) => n + val(b), 0), top = Math.max(1e-9, ...rows.map((b) => Math.abs(val(b))));
    /* Showrooms are few (one per branch), so all of them always show; other lists show the top 8. */
    const cap = key === 'branch' ? Infinity : 8;
    const open = !!s.open[key], shown = open ? rows : rows.slice(0, cap);
    const list = el('div', { class: 'ma-rows' });
    shown.forEach((b, i) => {
      const on = s.sel[key] && s.sel[key].has(b.name);
      const row = el('button', { type: 'button', class: 'ma-row' + (on ? ' is-on' : ''), 'aria-pressed': String(!!on),
        onclick: () => { hideTip(); const set = s.sel[key]; if (set.has(b.name)) set.delete(b.name); else set.add(b.name); s.shown = PAGE; render(); } },
        el('span', { class: 'ma-rank', text: String(i + 1) }),
        el('span', { class: 'ma-name', text: b.name }),
        el('span', { class: 'ma-track' }, el('span', { class: 'ma-fill', style: `width:${Math.max(0, val(b)) / top * 100}%;animation-delay:${i * 30}ms` })),
        el('span', { class: 'ma-val' }, fmtMetric(s, val(b)), prev ? delta(val(b), val(prev.get(b.name) || blankSum())) : null),
        el('span', { class: 'ma-share', text: total ? Math.round(val(b) / total * 100) + '%' : '' }));
      row.addEventListener('mousemove', (e) => {
        const lines = [b.name, `${nf(b.pcs)} pcs net · ${g1(b.g)} net g`, `${nf(b.lines)} sale lines` + (b.ret ? ` · ${nf(b.ret)} returned` : '')];
        if (prev) { const p0 = prev.get(b.name) || blankSum(); lines.push(`${cmp.label}: ${nf(p0.pcs)} pcs net · ${g1(p0.g)} net g`); }
        if (key === 'vendor' || key === 'branch') {
          const c = new Map();
          for (const it of hits) if ((it[key] || 'NA') === b.name) c.set(it.category, (c.get(it.category) || 0) + (it.qty || 0));
          const best = [...c].sort((x, y) => y[1] - x[1]).slice(0, 3);
          if (best.length) lines.push('Top: ' + best.map(([n, q]) => `${n} ${nf(q)}`).join(' · '));
        }
        showTip(e, lines);
      });
      row.addEventListener('mouseleave', hideTip);
      list.append(row);
    });
    if (!rows.length) list.append(el('p', { class: 'mg-empty', text: 'No sales.' }));
    const foot = rows.length > cap ? el('button', { type: 'button', class: 'mg-link ma-all', onclick: () => { s.open[key] = !open; renderAnalysis(hits); } },
      open ? 'Show top 8' : `Show all ${nf(rows.length)}`) : null;
    const csvName = { category: 'Category', product: 'Product', mfg: 'MFG type', design: 'Design', collection: 'Collection', vendor: 'Vendor', branch: 'Showroom' }[key] || key;
    
    return el('div', { class: 'ma-card ma-rank-card' }, el('div', { class: 'ma-card-head' }, head || el('h3', { text: title }), el('small', { text: `${nf(rows.length)}` })), list, foot);
  }

  function renderAnalysis(hits) {
    const box = ui.analysis;
    hideTip();
    box.hidden = !hits;
    lastHits = hits;
    if (!hits) { box.replaceChildren(); return; }
    const s = state.sold, from = soldFrom(), to = soldTo();
    const cmp = compareData(s, from, to), C = cmp && cmp.hits;
    const chip = (key, label) => el('button', { type: 'button', class: 'mg-chip' + (s.metric === key ? ' is-on' : ''),
      onclick: () => { s.metric = key; renderAnalysis(hits); } }, label);
    const head = el('div', { class: 'ma-head' },
      el('button', { type: 'button', class: 'ma-toggle', 'aria-expanded': String(s.anaOpen), onclick: () => { s.anaOpen = !s.anaOpen; renderAnalysis(hits); } },
        el('span', { class: 'ma-caret', 'aria-hidden': 'true' }), el('h2', { text: 'Analysis' })),
      el('span', { class: 'ma-window', text: from === to ? `${dayLabel(from)} ${from.slice(0, 4)} · ${DAYS[new Date(from + 'T00:00:00Z').getUTCDay()]}` : `${from} → ${to}` }),
      el('span', { class: 'mg-chips ma-metric', role: 'group', 'aria-label': 'Measure' }, chip('pcs', 'Pieces'), chip('g', 'Net g')));
    if (!s.anaOpen) { box.replaceChildren(head); return; }

    /* headline */
    const all = blankSum();
    const vendors = new Set(), shops = new Set();
    for (const it of hits) { add(all, it); vendors.add(it.vendor); shops.add(it.branch); }
    const pAll = blankSum(), pVendors = new Set();
    if (C) for (const it of C) { add(pAll, it); pVendors.add(it.vendor); }
    const kpi = (key, label, value, fmt, sub, was, opts) => {
      const v = el('div', { class: 'ma-kpi-val' });
      countTo(v, key, value, fmt);
      return el('div', { class: 'ma-kpi' }, el('div', { class: 'ma-kpi-label', text: label }), v,
        C ? el('div', { class: 'ma-kpi-cmp' }, delta(value, was, opts), el('span', { text: ` vs ${fmt(was)}` })) : null,
        sub ? el('div', { class: 'ma-kpi-sub', text: sub }) : null);
    };
    const kpis = el('div', { class: 'ma-kpis' },
      kpi('pcs', 'Pieces sold (net)', all.pcs, (v) => nf(Math.round(v)), `${nf(all.lines)} sale lines`, pAll.pcs),
      kpi('g', 'Net weight', all.g, (v) => g1(v) + ' g', all.pcs ? `${g1(all.g / all.pcs)} g a piece` : '', pAll.g),
      kpi('ret', 'Returned', all.ret, (v) => nf(Math.round(v)) + ' pcs', all.lines ? `${Math.round(all.ret / Math.max(1, all.lines) * 1000) / 10}% of lines` : '', pAll.ret, { worseUp: true }),
      kpi('vendors', 'Vendors', vendors.size, (v) => nf(Math.round(v)), `${nf(shops.size)} showrooms`, pVendors.size),
      valueTile(s, from, to, cmp));

    /* over time */
    const bk = buckets(from, to);
    for (const it of hits) { const b = bk.of.get(it.date); if (b) add(b, it); }
    const val = metricOf(s);
    const peak = bk.out.reduce((p, b) => (val(b) > val(p) ? b : p), bk.out[0]);
    let bkC = null;
    if (C) { bkC = buckets(cmp.from, cmp.to, bk.unit); for (const it of C) { const b = bkC.of.get(it.date); if (b) add(b, it); } }
    const span = (b) => (b.start === b.end ? `${dayLabel(b.start)} ${b.start.slice(0, 4)} · ${DAYS[new Date(b.start + 'T00:00:00Z').getUTCDay()]}` : `${dayLabel(b.start)} → ${dayLabel(b.end)} ${b.end.slice(0, 4)}`);
    /* Drawn at about the width it shows at, so the axis text stays readable on a phone. */
    const cw = Math.max(320, Math.min(960, box.clientWidth - 64)), wide = box.clientWidth > 900;
    const trend = columns({
      items: bk.out, value: val, W: wide ? Math.round(cw * 0.7) : cw, H: wide ? 190 : 200,
      every: Math.max(1, Math.ceil(bk.out.length / (cw < 500 ? 4 : 8))),
      xLabel: (b) => (bk.unit === 'month' ? monthLabel(b.start) : dayLabel(b.start)),
      tipOf: (b) => { const gb = bkC && bkC.out[bk.out.indexOf(b)];
        return [span(b), `${nf(b.pcs)} pcs net · ${g1(b.g)} net g`, `${nf(b.lines)} sale lines` + (b.ret ? ` · ${nf(b.ret)} returned` : ''),
          ...(gb ? [`Compare ${span(gb)}: ${fmtMetric(s, val(gb))}`] : []), 'Click: show only these days']; },
      onPick: (b) => { s.period = 'custom'; s.from = b.start; s.to = b.end; s.shown = PAGE; render(); },
      ghost: bkC ? bkC.out : null,
    });
    const unitText = { day: 'by day', week: 'by week', month: 'by month' }[bk.unit];

    /* day of week */
    const wk = WEEK.map((d) => blankSum({ key: d }));
    for (const it of hits) { const b = wk[WEEK.indexOf(it.weekday)]; if (b) add(b, it); }
    const wkC = C ? WEEK.map((d) => blankSum({ key: d })) : null;
    if (C) for (const it of C) { const b = wkC[WEEK.indexOf(it.weekday)]; if (b) add(b, it); }
    const days = columns({
      items: wk, value: val, W: wide ? 380 : Math.min(cw, 460), H: wide ? 190 : 200, xLabel: (b) => b.key, ghost: wkC,
      tipOf: (b) => [b.key, `${nf(b.pcs)} pcs net · ${g1(b.g)} net g`, `${nf(b.lines)} sale lines`,
        ...(wkC ? [`Compare: ${fmtMetric(s, val(wkC[WEEK.indexOf(b.key)]))}`] : []), s.sel.weekday.has(b.key) ? 'Click: clear this day' : 'Click: only this day'],
      onPick: (b) => { const set = s.sel.weekday; if (set.has(b.key)) set.delete(b.key); else set.add(b.key); s.shown = PAGE; render(); },
      isOn: (b) => s.sel.weekday.has(b.key),
    });

    const whatSel = el('select', { class: 'ma-what', 'aria-label': 'What sold, by' });
    for (const [k, label] of [['category', 'What sold: Category'], ['product', 'What sold: Product'], ['mfg', 'What sold: MFG type'], ['design', 'What sold: Design'], ['collection', 'What sold: Collection']])
      whatSel.append(el('option', { value: k, selected: s.what === k }, label));
    whatSel.addEventListener('change', () => { s.what = whatSel.value; renderAnalysis(hits); });

    const legend = C ? el('span', { class: 'ma-legend' }, el('i', { class: 'ma-key-bar' }), 'This period ', el('i', { class: 'ma-key-line' }), 'Compare') : null;
    box.replaceChildren(head, el('div', { class: 'ma-body' },
      compareNote(cmp, from, to),
      kpis,
      C ? moves(s, hits, cmp) : null,
      el('div', { class: 'ma-charts' },
        el('div', { class: 'ma-card' }, el('div', { class: 'ma-card-head' }, el('h3', { text: `Sales ${unitText}` }),
          peak && val(peak) > 0 ? el('small', { text: `Best: ${span(peak)} · ${fmtMetric(s, val(peak))}` }) : null, legend), trend),
        el('div', { class: 'ma-card' }, el('div', { class: 'ma-card-head' }, el('h3', { text: 'Day of week' }), legend && legend.cloneNode(true)), days)),
      el('div', { class: 'ma-ranks' },
        ranking(s, hits, { key: s.what, head: whatSel, cmp }),
        ranking(s, hits, { key: 'vendor', title: 'Vendors', cmp }),
        ranking(s, hits, { key: 'branch', title: 'Showrooms', cmp })),
      scorecard(s, hits, from, to, cmp)));
  }

  /* ── What is sold → Compare with (owner 2026-12-16) ─────────────────────
     The picked days against: the same number of days just before (prev), the same days a year
     before (year), or own dates (custom). Inside the year of sale lines the compare uses those lines
     with every filter. Older days come from /sales-sums: sums per day × showroom × vendor × main, so
     only the Showroom, Collection, Vendor and Day filters apply; with any other filter (or a search)
     there is no compare. Codes came in mid-November 2026: older sales are mostly No code / No name,
     so a Category / Product / MFG / Design change is not like for like (the note says so). */
  const CMPS = [['none', 'None'], ['prev', 'Previous period'], ['year', 'Last year'], ['custom', 'Own dates']];
  const SUMS_KEYS = ['branch', 'collection', 'vendor', 'weekday'];
  const MAIN_TITLE = { 'gold-plain': 'Gold Plain', pjws: 'PJWS', 'diamond-jewellery': 'Diamond' };   // = divisions.json collections / photoOnly
  const sumsKept = new Map();   // 'from|to' → { ready, rows, error }
  let lastHits = null;
  const yearBack = (d) => { const y = +d.slice(0, 4) - 1, md = d.slice(5) === '02-29' ? '02-28' : d.slice(5); return `${y}-${md}`; };
  function cmpRange(s, from, to) {
    const n = dayNo(to) - dayNo(from) + 1;
    if (s.cmp === 'prev') return { from: plusDays(from, -n), to: plusDays(from, -1), label: 'Previous period' };
    if (s.cmp === 'year') return { from: yearBack(from), to: yearBack(to), label: 'Last year' };
    if (s.cmp === 'custom') {
      let a = s.cmpFrom || plusDays(from, -n), b = s.cmpTo || plusDays(from, -1);
      if (a > b) [a, b] = [b, a];
      return { from: a, to: b, label: 'Compare' };
    }
    return null;
  }
  const cmpHas = (cmp, key) => !!(cmp && cmp.hits && (cmp.kind === 'detail' || SUMS_KEYS.includes(key)));
  const sumBy = (list, key) => { const m = new Map(); for (const it of list) { const k = it[key] || 'NA'; let b = m.get(k); if (!b) m.set(k, b = blankSum({ name: k })); add(b, it); } return m; };
  function compareData(s, from, to) {
    if (s.cmp === 'none') return null;
    const r = cmpRange(s, from, to);
    r.days = dayNo(r.to) - dayNo(r.from) + 1;
    if (r.days > 400) return { ...r, error: 'Pick at most 400 days to compare.' };
    if (r.to > catalog.to) return { ...r, error: 'The compare days must end by ' + catalog.to + '.' };
    if (catalog.from && r.from >= catalog.from) {
      const all = catalog.sold.filter((x) => x.date >= r.from && x.date <= r.to);
      const coded = all.length ? all.filter((x) => !x.noCode && !x.noName).length / all.length : 1;
      return { ...r, kind: 'detail', hits: all.filter((it) => passes(it, s)), coded };
    }
    const c = sumsFor(r.from, r.to);
    if (!c.ready) return { ...r, loading: true };
    if (c.error) { sumsKept.delete(r.from + '|' + r.to); return { ...r, error: 'Older sales could not load: ' + c.error }; }
    const blocked = sumsBlocked(s);
    if (blocked.length) return { ...r, kind: 'sums', blocked };
    return { ...r, kind: 'sums', coded: 0, hits: sumsPick(c.rows, s) };
  }
  /* Sales sums of a span from /sales-sums, kept in the page; a render follows when they come. */
  function sumsFor(from, to) {
    const key = from + '|' + to;
    let c = sumsKept.get(key);
    if (c) return c;
    sumsKept.set(key, c = { ready: false });
    get(`${API}/sales-sums?from=${from}&to=${to}`).then(async (res) => {
      let body = {};
      try { body = JSON.parse(await res.blob.text()); } catch { /* not JSON */ }
      if (!res.ok) throw new Error((body.error && body.error.message) || body.message || ('Error ' + res.status));
      c.rows = body.rows.map(([date, branch, vendor, main, lines, pcs, nw, ret, value]) => ({ date, branch, vendor, collection: MAIN_TITLE[main] || main,
        weekday: DAYS[new Date(date + 'T00:00:00Z').getUTCDay()], lines, qty: pcs, nw, ret, value: value || 0 }));
    }).catch((e) => { c.error = e.message || 'Could not load.'; }).then(() => {
      c.ready = true;
      if (state.view === 'sold' && lastHits && ui.analysis.isConnected) renderAnalysis(lastHits);
    });
    return c;
  }
  const sumsBlocked = (s) => [...FACETS.filter((f) => !SUMS_KEYS.includes(f.key) && s.sel[f.key].size).map((f) => f.title), ...(s.q ? ['Search'] : [])];
  const sumsPick = (rows, s) => rows.filter((x) => SUMS_KEYS.every((k) => !s.sel[k].size || s.sel[k].has(x[k])));
  /* Sale value ₹ of a span with the page's filters: { value, byVendor } | { loading } | { blocked } | { error }. */
  function valueOf(s, from, to) {
    const c = sumsFor(from, to);
    if (!c.ready) return { loading: true };
    if (c.error) { sumsKept.delete(from + '|' + to); return { error: c.error }; }
    const blocked = sumsBlocked(s);
    if (blocked.length) return { blocked };
    const rows = sumsPick(c.rows, s), byVendor = new Map();
    let value = 0, pcs = 0;
    for (const x of rows) { value += x.value; pcs += x.qty; byVendor.set(x.vendor, (byVendor.get(x.vendor) || 0) + x.value); }
    return { value, pcs, byVendor };
  }
  const inr = (v) => { const a = Math.abs(v), sg = v < 0 ? '−' : '';
    return a >= 1e7 ? `${sg}₹${(a / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr` : a >= 1e5 ? `${sg}₹${(a / 1e5).toLocaleString('en-IN', { maximumFractionDigits: 2 })} L` : `${sg}₹${Math.round(a).toLocaleString('en-IN')}`; };
  /* Sale value ₹ (owner 2026-12-16: sums only, from /sales-sums). Only the Showroom, Collection, Vendor and
     Day filters can apply to it; with another filter or a search the tile says so. */
  function valueTile(s, from, to, cmp) {
    const v = valueOf(s, from, to), box = el('div', { class: 'ma-kpi ma-kpi-value' }, el('div', { class: 'ma-kpi-label', text: 'Sale value' }));
    if (v.loading) return box.append(el('div', { class: 'ma-kpi-val ma-kpi-wait', text: '…' })), box;
    if (v.error) return box.append(el('div', { class: 'ma-kpi-sub', text: 'Could not load: ' + v.error })), box;
    if (v.blocked) return box.append(el('div', { class: 'ma-kpi-val', text: '—' }), el('div', { class: 'ma-kpi-sub', text: `Kept by showroom, collection, vendor and day only: clear ${v.blocked.join(', ')}` })), box;
    const val = el('div', { class: 'ma-kpi-val' });
    countTo(val, 'value', v.value, inr);
    box.append(val);
    if (cmp && !cmp.error && !cmp.loading && !cmp.blocked) {
      const w = valueOf(s, cmp.from, cmp.to);
      if (!w.loading && !w.error && !w.blocked) box.append(el('div', { class: 'ma-kpi-cmp' }, delta(v.value, w.value), el('span', { text: ` vs ${inr(w.value)}` })));
    }
    box.append(el('div', { class: 'ma-kpi-sub', text: v.pcs > 0 ? `${inr(v.value / v.pcs)} a piece · with tax` : 'with tax' }));
    return box;
  }

  /* ▲ / ▼ and the change in %; green up, red down (worseUp: the other way, for returns). Arrow + text, never colour alone. */
  function delta(now, was, { worseUp = false } = {}) {
    if (!was && !now) return el('span', { class: 'ma-delta', text: '—' });
    if (!was) return el('span', { class: 'ma-delta ' + (worseUp ? 'is-bad' : 'is-good'), text: 'new' });
    const k = (now - was) / Math.abs(was), pctTxt = Math.abs(k) < 0.1 ? (Math.round(Math.abs(k) * 1000) / 10) : Math.round(Math.abs(k) * 100);
    if (!pctTxt) return el('span', { class: 'ma-delta', text: '0%' });
    const up = k > 0;
    return el('span', { class: 'ma-delta ' + (up !== worseUp ? 'is-good' : 'is-bad'), title: 'Before: ' + g1(was) }, (up ? '▲ ' : '▼ ') + pctTxt + '%');
  }
  function compareNote(cmp, from, to) {
    if (!cmp) return null;
    const when = `${cmp.from} → ${cmp.to}`;
    const n = dayNo(to) - dayNo(from) + 1;
    const len = cmp.days !== n ? ` (${nf(cmp.days)} days against ${nf(n)})` : '';
    let text, cls = 'ma-cmp-note';
    if (cmp.error) { text = cmp.error; cls += ' is-warn'; }
    else if (cmp.loading) text = `Loading the sales of ${when}…`;
    else if (cmp.blocked) { text = `Sales of ${when} are kept only by showroom, collection, vendor and day. Clear ${cmp.blocked.join(', ')} to compare.`; cls += ' is-warn'; }
    else {
      text = `Compared with ${when}${len}.`;
      if (cmp.kind === 'sums') text += ' Older sales have no category, so the change is shown for showrooms, vendors, collections and days.';
      else if (cmp.coded < 0.8) { text += ` Only ${Math.round(cmp.coded * 100)}% of those sales have a category (codes started in mid-November), so Category, Product, MFG and Design changes are not like for like.`; cls += ' is-warn'; }
    }
    return el('p', { class: cls, role: 'status', text });
  }
  /* Biggest rise and fall between the two periods, by a chosen field. */
  /* What went up, what went down (owner 2026-12-16: "kya chez increase huve h ar decrese huvi h vo b show krvado").
     Right under the tiles, on the tray: the 8 biggest rises and falls by Vendor / Showroom / Collection /
     Category / Product / MFG / Design, against the Compare days (Previous period by default). 3D bars: gold up,
     ruby down (changes.css). Click a row to pick it. Older compare days (sums) offer only Vendor / Showroom / Collection. */
  let mvFirst = true;
  function moves(s, hits, cmp) {
    const keys = [['vendor', 'Vendor'], ['branch', 'Showroom'], ['collection', 'Collection'], ['category', 'Category'], ['product', 'Product'], ['mfg', 'MFG type'], ['design', 'Design']]
      .filter(([k]) => cmpHas(cmp, k));
    if (!keys.some(([k]) => k === s.moves)) s.moves = keys[0][0];
    const val = metricOf(s), now = sumBy(hits, s.moves), was = sumBy(cmp.hits, s.moves);
    const diffs = [...new Set([...now.keys(), ...was.keys()])].map((k) => {
      const a = now.get(k) || blankSum(), b = was.get(k) || blankSum();
      return { name: k, now: val(a), was: val(b), d: val(a) - val(b) };
    });
    const by = el('span', { class: 'mg-chips mv-by', role: 'group', 'aria-label': 'Changes by' },
      ...keys.map(([k, l]) => el('button', { type: 'button', class: 'mg-chip' + (s.moves === k ? ' is-on' : ''), 'aria-pressed': String(s.moves === k),
        onclick: () => { s.moves = k; mvFirst = true; renderAnalysis(lastHits); } }, l)));
    const fmt = (v) => fmtMetric(s, v);
    const rise = diffs.filter((x) => x.d > 0).sort((a, b) => b.d - a.d).slice(0, 8);
    const fall = diffs.filter((x) => x.d < 0).sort((a, b) => a.d - b.d).slice(0, 8);
    const big = Math.max(1e-9, ...rise.map((r) => r.d), ...fall.map((r) => -r.d));
    const list = (rows, up) => el('div', { class: 'mv-col' }, el('h3', { class: 'mv-h', text: up ? '▲ Went up most' : '▼ Went down most' }),
      ...(rows.length ? rows.map((r, i) => {
        const on = s.sel[s.moves] && s.sel[s.moves].has(r.name);
        const pct = r.was ? Math.abs(r.d) / r.was * 100 : null;
        return el('button', { type: 'button', class: 'mv-row' + (on ? ' is-on' : ''), 'aria-pressed': String(!!on),
          title: `${r.name}: ${fmt(r.was)} → ${fmt(r.now)}. Click to ${on ? 'clear' : 'pick'} it.`,
          onclick: () => { const set = s.sel[s.moves]; if (set.has(r.name)) set.delete(r.name); else set.add(r.name); s.shown = PAGE; render(); } },
          el('span', { class: 'mv-name', text: r.name }),
          el('span', { class: 'mv-val', text: (up ? '+' : '−') + fmt(Math.abs(r.d)) }),
          el('span', { class: 'mv-track' }, el('span', { class: 'mv-bar', style: `--w:${Math.max(3, Math.round(100 * Math.abs(r.d) / big))}%;--c:${up ? '#e9c66f' : '#ec6f7f'};--i:${i}` })),
          el('span', { class: 'mv-sub', text: `${fmt(r.was)} → ${fmt(r.now)}` + (pct != null ? ` · ${up ? '+' : '−'}${pct.toLocaleString('en-IN', { maximumFractionDigits: pct < 1 ? 2 : 1 })}%` : ' · new') }));
      }) : [el('p', { class: 'mv-none', text: up ? 'Nothing went up.' : 'Nothing went down.' })]));
    const stage = el('div', { class: 'mv-stage' + (mvFirst ? ' is-first' : '') }, list(rise, true), list(fall, false));
    mvFirst = false;
    return el('section', { class: 'ma-moves mv-tray-sold', 'aria-label': 'What went up, what went down' },
      el('div', { class: 'mv-head' }, el('h3', { class: 'mv-title', text: 'What went up, what went down' }),
        el('small', { text: `${cmp.label}: ${cmp.from} → ${cmp.to}, against ${soldFrom()} → ${soldTo()}` })),
      by, stage);
  }

  /* ── Vendor scorecard (owner 2026-12-16: "Sale + stock", inside Analysis, follows From–To, no grade) ─
     Per vendor: sold in the picked days (net pcs, net g, returned), in stock now (sums from the API),
     sell-through = sold ÷ (sold + in stock). Stock follows the Collection, Showroom, Category and Vendor
     picks; the other picks and the search apply to sales only (stock is not sent piece by piece). */
  const STOCK_KEYS = ['collection', 'branch', 'category', 'vendor'];
  function scorecard(s, hits, from, to, cmp) {
    const m = new Map();
    const row = (v) => m.get(v) ?? m.set(v, { name: v, lines: 0, pcs: 0, g: 0, ret: 0, stock: 0, sg: 0, shops: new Set(), cats: new Map() }).get(v);
    for (const it of hits) {
      const r = row(it.vendor); add(r, it);
      r.shops.add(it.branch); r.cats.set(it.category, (r.cats.get(it.category) || 0) + (it.qty || 0));
    }
    const pass = (x) => STOCK_KEYS.every((k) => !s.sel[k].size || s.sel[k].has(x[k]));
    for (const x of catalog.vendorStock) if (pass(x)) { const r = row(x.vendor); r.stock += x.pcs; r.sg += x.nw; }
    const prev = cmpHas(cmp, 'vendor') ? sumBy(cmp.hits, 'vendor') : null;
    if (prev) for (const k of prev.keys()) row(k);
    const money = valueOf(s, from, to), hasMoney = !!money.byVendor;
    const rows = [...m.values()];
    for (const r of rows) r.was = prev ? (prev.get(r.name)?.pcs || 0) : 0;
    for (const r of rows) r.st = r.pcs + r.stock > 0 ? Math.max(0, r.pcs) / (Math.max(0, r.pcs) + r.stock) : null;
    const cols = [
      { key: 'name', label: 'Vendor', v: (r) => r.name },
      { key: 'pcs', label: 'Sold pcs', v: (r) => r.pcs },
      ...(prev ? [{ key: 'chg', label: 'Change', v: (r) => r.pcs - r.was }] : []),
      { key: 'g', label: 'Sold g', v: (r) => r.g },
      ...(hasMoney ? [{ key: 'inr', label: 'Sale ₹', v: (r) => money.byVendor.get(r.name) || 0 }] : []),
      { key: 'ret', label: 'Returned', v: (r) => (r.lines ? r.ret / r.lines : -1) },
      { key: 'stock', label: 'In stock pcs', v: (r) => r.stock },
      { key: 'sg', label: 'Stock g', v: (r) => r.sg },
      { key: 'st', label: 'Sell-through', v: (r) => (r.st == null ? -1 : r.st) },
    ];
    const by = cols.find((c) => c.key === s.vsort.key) || cols[1];
    rows.sort((a, b) => { const x = by.v(a), y = by.v(b); return (typeof x === 'string' ? x.localeCompare(y) : x - y) * s.vsort.dir || b.pcs - a.pcs || a.name.localeCompare(b.name); });
    const open = !!s.open.scorecard, shown = open ? rows : rows.slice(0, 15);
    const tot = rows.reduce((a, r) => ({ pcs: a.pcs + r.pcs, g: a.g + r.g, ret: a.ret + r.ret, lines: a.lines + r.lines, stock: a.stock + r.stock, sg: a.sg + r.sg }), { pcs: 0, g: 0, ret: 0, lines: 0, stock: 0, sg: 0 });
    const stOf = (pcs, stock) => (pcs + stock > 0 ? Math.max(0, pcs) / (Math.max(0, pcs) + stock) : null);
    const pct = (v) => (v == null ? '—' : (v < 0.1 && v > 0 ? (Math.round(v * 1000) / 10) : Math.round(v * 100)) + '%');
    const bar = (v) => el('span', { class: 'vs-st' }, el('span', { class: 'vs-st-track' }, el('span', { class: 'vs-st-fill', style: `width:${Math.round((v || 0) * 100)}%` })), el('span', { text: pct(v) }));
    const th = (c) => {
      const on = s.vsort.key === c.key;
      return el('th', { class: c.key === 'name' ? 'vs-name' : 'vs-num', 'aria-sort': on ? (s.vsort.dir < 0 ? 'descending' : 'ascending') : 'none' },
        el('button', { type: 'button', onclick: () => { s.vsort = on ? { key: c.key, dir: -s.vsort.dir } : { key: c.key, dir: c.key === 'name' ? 1 : -1 }; renderAnalysis(hits); } },
          c.label, el('span', { class: 'vs-arrow', text: on ? (s.vsort.dir < 0 ? ' ↓' : ' ↑') : '' })));
    };
    const body = el('tbody');
    shown.forEach((r) => {
      const on = s.sel.vendor.has(r.name);
      const top = [...r.cats].sort((a, b) => b[1] - a[1]).slice(0, 3);
      const tr = el('tr', { class: on ? 'is-on' : '' },
        el('th', { class: 'vs-name' }, el('button', { type: 'button', 'aria-pressed': String(on), title: on ? 'Clear this vendor' : 'Show only this vendor',
          onclick: () => { hideTip(); if (on) s.sel.vendor.delete(r.name); else s.sel.vendor.add(r.name); s.shown = PAGE; render(); } }, r.name)),
        el('td', { class: 'vs-num', text: nf(r.pcs) }),
        prev ? el('td', { class: 'vs-num vs-chg' }, delta(r.pcs, r.was), el('small', { text: ` from ${nf(r.was)}` })) : null,
        el('td', { class: 'vs-num', text: g1(r.g) }),
        hasMoney ? el('td', { class: 'vs-num', text: money.byVendor.has(r.name) ? inr(money.byVendor.get(r.name)) : '—' }) : null,
        el('td', { class: 'vs-num' + (r.lines && r.ret / r.lines >= 0.05 ? ' vs-bad' : ''), text: r.ret ? `${nf(r.ret)} · ${pct(r.ret / r.lines)}` : (r.lines ? '0' : '—') }),
        el('td', { class: 'vs-num', text: nf(r.stock) }),
        el('td', { class: 'vs-num', text: g1(r.sg) }),
        el('td', { class: 'vs-num' }, bar(r.st)));
      tr.addEventListener('mousemove', (e) => showTip(e, [r.name,
        `Sold ${nf(r.pcs)} pcs net · ${g1(r.g)} g · ${nf(r.lines)} sale lines` + (r.ret ? ` · ${nf(r.ret)} returned` : ''),
        `In stock ${nf(r.stock)} pcs · ${g1(r.sg)} g`,
        ...(prev ? [`${cmp.label} (${cmp.from} → ${cmp.to}): ${nf(r.was)} pcs`] : []),
        r.shops.size ? `Sold in ${nf(r.shops.size)} showrooms: ${[...r.shops].sort().join(', ')}` : 'No sale in these days',
        top.length ? 'Top: ' + top.map(([n, q]) => `${n} ${nf(q)}`).join(' · ') : ''].filter(Boolean)));
      tr.addEventListener('mouseleave', hideTip);
      body.append(tr);
    });
    if (!rows.length) body.append(el('tr', {}, el('td', { colspan: String(cols.length), class: 'mg-empty', text: 'No vendor matches.' })));
    const totWas = rows.reduce((n, r) => n + r.was, 0);
    const foot = el('tfoot', {}, el('tr', {}, el('th', { class: 'vs-name', text: `All ${nf(rows.length)} vendors` }),
      el('td', { class: 'vs-num', text: nf(tot.pcs) }), prev ? el('td', { class: 'vs-num vs-chg' }, delta(tot.pcs, totWas), el('small', { text: ` from ${nf(totWas)}` })) : null,
      el('td', { class: 'vs-num', text: g1(tot.g) }), hasMoney ? el('td', { class: 'vs-num', text: inr(money.value) }) : null,
      el('td', { class: 'vs-num', text: tot.ret ? `${nf(tot.ret)} · ${pct(tot.ret / tot.lines)}` : '0' }),
      el('td', { class: 'vs-num', text: nf(tot.stock) }), el('td', { class: 'vs-num', text: g1(tot.sg) }),
      el('td', { class: 'vs-num' }, bar(stOf(tot.pcs, tot.stock)))));
    const salesOnly = ['product', 'mfg', 'design', 'weight', 'weekday'].filter((k) => s.sel[k].size).map((k) => FACETS.find((f) => f.key === k).title);
    if (s.q) salesOnly.push('search');
    const note = `Sold: ${from === to ? from : from + ' → ' + to}. In stock: ${catalog.stockDate}. Sell-through = sold ÷ (sold + in stock).`
      + (salesOnly.length ? ` ${salesOnly.join(', ')} pick${salesOnly.length > 1 ? 's' : ''} narrow the sales only, not the stock.` : '');
    return el('div', { class: 'ma-card vs-card' },
      el('div', { class: 'ma-card-head' }, el('h3', { text: 'Vendor scorecard' }), el('small', { text: 'Click a heading to sort, a vendor to pick it.' }),
        dl(`vendor-scorecard-${from}-to-${to}`, () => {
          const head = ['Vendor', 'Sold pcs', ...(prev ? [`Sold pcs ${cmp.from} to ${cmp.to}`] : []), 'Sold net g', ...(hasMoney ? ['Sale value ₹'] : []), 'Returned pcs', 'Sale lines', 'In stock pcs', 'Stock net g', 'Sell-through %'];
          const out = rows.map((r) => [r.name, r.pcs, ...(prev ? [r.was] : []), r.g, ...(hasMoney ? [money.byVendor.get(r.name) || 0] : []), r.ret, r.lines, r.stock, r.sg, r.st == null ? '' : Math.round(r.st * 1000) / 10]);
          return [head, ...out];
        })),
      el('p', { class: 'vs-note', text: note }),
      el('div', { class: 'vs-wrap' }, el('table', { class: 'vs-table' }, el('thead', {}, el('tr', {}, ...cols.map(th))), body, foot)),
      rows.length > 15 ? el('button', { type: 'button', class: 'mg-link ma-all', onclick: () => { s.open.scorecard = !open; renderAnalysis(hits); } },
        open ? 'Show top 15' : `Show all ${nf(rows.length)}`) : null);
  }

  function card(it, sold) {
    const img = el('img', { alt: 'Tag ' + it.tag, 'data-tag': it.tag, decoding: 'async' });
    const photo = el('div', { class: 'mg-photo is-loading' }, img);
    seen.observe(img);
    const ret = sold && it.qty < 0;
    return el('article', { class: 'mg-card' + (ret ? ' is-return' : ''), tabindex: '0', onclick: () => open(it, sold),
      onkeydown: (e) => { if (e.key === 'Enter') open(it, sold); } },
    photo,
    el('div', { class: 'mg-info' },
      el('div', { class: 'mg-line1' }, el('b', { text: it.tag }), el('span', { class: 'mg-badge', text: it.branch }), ret ? el('span', { class: 'mg-badge mg-ret', text: 'Return' }) : null,
        it.noCode ? el('span', { class: 'mg-badge mg-nocode', title: 'Sold before its tag had the new code', text: 'No code' }) : null,
        it.noName ? el('span', { class: 'mg-badge mg-nocode', title: 'Never in a stock snapshot: no name known', text: 'No name' }) : null),
      sold ? el('div', { class: 'mg-date', text: 'Sold ' + it.date }) : null,
      el('div', { class: 'mg-nw' }, g3(Math.abs(it.nw ?? NaN)), el('small', { text: ' net g' })),
      el('dl', {},
        el('dt', { text: it.noCode ? 'Product' : 'Category' }), el('dd', { text: it.noCode ? (it.product || '—') : it.category }),
        el('dt', { text: 'MFG' }), el('dd', { text: it.mfg || '—' }),
        el('dt', { text: 'Design' }), el('dd', { text: it.design || '—' }),
        el('dt', { text: 'Size' }), el('dd', { text: it.size || '—' }),
        sold ? [el('dt', { text: 'Vendor' }), el('dd', { text: it.vendor || '—' })] : null)));
  }

  /* ── big photo ─────────────────────────────────────────────────────── */
  let dialog = null;
  function open(it, sold) {
    dialog?.remove();
    const img = el('img', { alt: 'Tag ' + it.tag });
    const box = el('div', { class: 'mg-big is-loading' }, img);
    const close = () => { dialog?.remove(); dialog = null; document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    const rows = [['Tag ID', it.tag], ['Showroom', it.branch], ...(sold ? [['Sale date', it.date], ['Qty', String(it.qty)]] : []),
      ['Net weight', g3(Math.abs(it.nw ?? NaN)) + ' g'], ['Collection', it.collection], ['Category', it.category], ['Product', it.product],
      ['MFG type', it.mfg], ['Design', it.design], ['Size', it.size], ...(sold ? [['Vendor', it.vendor], ['Day', it.weekday]] : [])];
    dialog = el('div', { class: 'mg-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Tag ' + it.tag, onclick: (e) => { if (e.target === dialog) close(); } },
      el('div', { class: 'mg-dialog-box' },
        el('button', { class: 'mg-close', type: 'button', 'aria-label': 'Close', onclick: close }, '×'),
        box,
        el('dl', { class: 'mg-detail' }, rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v || '—' })]))));
    document.body.append(dialog);
    get(`${API}/photo/full/${encodeURIComponent(it.tag)}`).then((r) => (r.ok && r.blob.size ? r.blob : null)).catch(() => null).then((b) => {
      box.classList.remove('is-loading');
      if (b) { const u = URL.createObjectURL(b); img.onload = () => setTimeout(() => URL.revokeObjectURL(u), 1000); img.src = u; }
      else { img.remove(); box.classList.add('is-none'); }
    });
  }

  /* ── Transfer suggestions (owner 2026-12-16) ───────────────────────────
     GET /api/stock/merch/transfer: norm cells (category × MFG × design × weight slab) where one
     showroom is above its norm and another below it. Only the pieces above the norm move, so no
     showroom goes under its norm. Pairing: the showroom short by most first, from the showroom with
     the most extra; "Same zone first" tries the same zone before any other. Suggested pieces: the
     lowest tag numbers first (the older tags). */
  let trData = null, trLoading = null, trHost = null;
  const tr = { mode: 'zone', coll: 'all', from: '', to: '', focus: '', q: '', open: new Set(), all: new Set(), allRoutes: false };
  /* Speed: a cell's pairing depends only on the cell and the mode, so it is worked out once per mode
     and kept on the cell (a filter click no longer pairs all 584+ cells again). */
  /* A cell's line under its category: MFG · design (Gold Plain, PJWS) or the master code (Diamond). */
  const cellSub = (c) => [c.mfg, c.design].filter(Boolean).join(' · ') || (c.code ? 'Code ' + c.code : '');
  const paired = (cell, mode, zones) => ((cell._pair ??= {})[mode] ??= pairCell(cell, mode, zones));
  let odFirst = true;
  const loadTransfer = () => trLoading ??= get(API + '/transfer').then(async (r) => {
    let body = {};
    try { body = JSON.parse(await r.blob.text()); } catch { /* not JSON */ }
    if (!r.ok) throw new Error((body.error && body.error.message) || body.message || ('Error ' + r.status));
    body.collections.forEach((c) => c.cells.forEach((cell, i) => {
      cell.key = `${c.id}:${i}`; cell.collection = c.title;
      for (const list of Object.values(cell.pieces)) list.sort((a, b) => (Number(a[0]) - Number(b[0])) || (a[0] < b[0] ? -1 : 1));
      cell.text = [cell.category, cell.mfg, cell.design, cell.code, cell.slab, c.title, ...Object.values(cell.pieces).flat().map((p) => p[0])].join(' ').toLowerCase();
    }));
    return (trData = body);
  }).catch((e) => { trLoading = null; throw e; });

  function pairCell(cell, mode, zones) {
    const over = cell.branches.filter(([, n, s]) => s > n).map(([b, n, s]) => ({ b, left: s - n }));
    const under = cell.branches.filter(([, n, s]) => s < n).map(([b, n, s]) => ({ b, need: n - s }));
    under.sort((x, y) => y.need - x.need || x.b.localeCompare(y.b));
    const moves = new Map();
    const take = (u, pool) => {
      pool.sort((x, y) => y.left - x.left || x.b.localeCompare(y.b));
      for (const o of pool) {
        if (!u.need) break;
        if (!o.left) continue;
        const n = Math.min(u.need, o.left); o.left -= n; u.need -= n;
        const k = o.b + '>' + u.b, m = moves.get(k) || { from: o.b, to: u.b, pcs: 0, same: !!zones[o.b] && zones[o.b] === zones[u.b] };
        m.pcs += n; moves.set(k, m);
      }
    };
    if (mode === 'zone') for (const u of under) take(u, over.filter((o) => zones[o.b] && zones[o.b] === zones[u.b]));
    for (const u of under) take(u, over);
    /* The suggested pieces: each extra showroom's pieces in tag order, handed out move by move. */
    const used = {};
    const list = [...moves.values()].map((m) => {
      const pool = cell.pieces[m.from] || [], at = used[m.from] || 0;
      used[m.from] = at + m.pcs;
      return { ...m, cell, pieces: pool.slice(at, at + m.pcs) };
    });
    return { moves: list, unmet: under.reduce((n, u) => n + u.need, 0) };
  }

  function transferView() {
    const host = trHost, d = trData, zones = d.zones || {};
    const cells = d.collections.filter((c) => tr.coll === 'all' || c.id === tr.coll).flatMap((c) => c.cells)
      .filter((c) => !tr.q || tr.q.split(/\s+/).every((w) => c.text.includes(w)));
    const all = [];
    let unmet = 0;
    for (const c of cells) { const p = paired(c, tr.mode, zones); all.push(...p.moves); unmet += p.unmet; }
    const moves = all.filter((m) => (!tr.from || m.from === tr.from) && (!tr.to || m.to === tr.to) && (!tr.focus || m.from === tr.focus || m.to === tr.focus));
    const pcs = moves.reduce((n, m) => n + m.pcs, 0), same = moves.filter((m) => m.same).reduce((n, m) => n + m.pcs, 0);
    const grams = moves.reduce((n, m) => n + m.pieces.reduce((g, p) => g + (p[1] || 0), 0), 0);
    /* Diamond pieces also carry their carat (5th value): shown beside the grams when any moves. */
    const ctOf = (list) => list.reduce((n, m) => n + m.pieces.reduce((c, p) => c + (p[4] || 0), 0), 0);
    const withCt = (g, ct) => `${g1(g)} g${ct ? ` · ${ct.toLocaleString('en-IN', { maximumFractionDigits: 2 })} ct` : ''}`;
    /* Short / filled are for the whole collection (not the search or showroom pick). */
    const inColl = d.collections.filter((c) => tr.coll === 'all' || c.id === tr.coll);
    const short = inColl.reduce((n, c) => n + c.shortPcs, 0);
    const filled = inColl.flatMap((c) => c.cells).reduce((n, c) => n + paired(c, tr.mode, zones).moves.reduce((k, m) => k + m.pcs, 0), 0);

    /* Compact layout (owner 2026-12-17: "jitna chota ar less scrolling basic understanding interface ho utna acha
       hai, norms ki color scheme match krna"): one filter row; three tiles as on the Norms page (the first navy);
       a two-line showroom strip (Sends = has extra, red as "above norm"; Gets = short, green as "below norm");
       the 10 biggest routes, the rest one click away; the note at the end. */
    const q = el('input', { type: 'search', placeholder: 'Search category, MFG, design or tag ID', value: tr.q, autocomplete: 'off', 'aria-label': 'Search' });
    let qt = 0;
    q.addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(() => { tr.q = q.value.trim().toLowerCase(); transferView(); q2()?.focus(); }, 300); });
    const q2 = () => host.querySelector('.tr-top input[type=search]');
    const pick = (label, value, options, set) => {
      const s = el('select', { 'aria-label': label }, ...options.map(([v, text]) => el('option', { value: v, selected: value === v }, text)));
      s.addEventListener('change', () => { set(s.value); transferView(); });
      return el('label', { class: 'tr-field' }, el('span', { text: label }), s);
    };
    const shops = d.branches.map((b) => [b, b]);
    const csv = dl(`transfer-${trData.stockDate}`, () => transferRows(moves));
    const top = el('div', { class: 'tr-top' },
      el('label', { class: 'tr-field tr-search' }, el('span', { text: 'Search' }), q),
      pick('Product category', tr.coll, [['all', 'All'], ...d.collections.map((c) => [c.id, c.title])], (v) => { tr.coll = v; }),
      pick('From', tr.from, [['', 'All showrooms'], ...shops], (v) => { tr.from = v; }),
      pick('To', tr.to, [['', 'All showrooms'], ...shops], (v) => { tr.to = v; }),
      pick('Pairing', tr.mode, [['zone', 'Same zone first'], ['any', 'Anywhere']], (v) => { tr.mode = v; }),
      csv);

    const routeCount = new Set(moves.map((m) => m.from + '>' + m.to)).size;
    const tile = (label, value, unit, sub) => el('div', { class: 'tr-kpi' }, el('div', { class: 'tr-kpi-label', text: label }),
      el('div', { class: 'tr-kpi-val' }, value, unit ? el('small', { text: unit }) : null), el('div', { class: 'tr-kpi-sub', text: sub }));
    const tiles = el('div', { class: 'tr-kpis' },
      tile('Pieces to move', nf(pcs), 'pcs', `${withCt(grams, ctOf(moves))} · ${nf(routeCount)} routes · ${pcs ? Math.round(same / pcs * 100) : 0}% in the same zone`),
      tile('Shortage filled', short ? Math.round(filled / short * 100) + '%' : '—', '', `${nf(filled)} of ${nf(short)} pcs short`),
      tile('Still to buy', nf(Math.max(0, short - filled)), 'pcs', 'short, with no extra pieces in any showroom'));

    /* Showroom strip: what each showroom sends and gets (all routes of the picked product category). Click to see its routes. */
    const zoneOf = (b) => zones[b] || '';
    const order = [...d.branches].sort((a, b) => zoneOf(a).localeCompare(zoneOf(b)) || d.branches.indexOf(a) - d.branches.indexOf(b));
    const sends = {}, gets = {};
    for (const m of all) { sends[m.from] = (sends[m.from] || 0) + m.pcs; gets[m.to] = (gets[m.to] || 0) + m.pcs; }
    const strip = el('table', { class: 'tr-shops' },
      el('thead', {}, el('tr', {}, el('th', { scope: 'col', class: 'tr-shops-corner', text: 'Showroom' }),
        ...order.map((b) => el('th', { scope: 'col', class: tr.focus === b ? 'is-on' : '' },
          el('button', { type: 'button', 'aria-pressed': String(tr.focus === b), title: `Show only ${b}'s routes`, onclick: () => { tr.focus = tr.focus === b ? '' : b; transferView(); } },
            el('b', { text: b }), el('small', { text: zoneOf(b) })))))),
      el('tbody', {},
        el('tr', { class: 'tr-sends' }, el('th', { scope: 'row', text: 'Sends (extra)' }), ...order.map((b) => el('td', { text: sends[b] ? nf(sends[b]) : '–' }))),
        el('tr', { class: 'tr-gets' }, el('th', { scope: 'row', text: 'Gets (short)' }), ...order.map((b) => el('td', { text: gets[b] ? nf(gets[b]) : '–' })))));

    /* Routes, biggest first; a route opens its lines (norm cell, pcs, why) and the suggested pieces. */
    const routes = new Map();
    for (const m of moves) { const k = m.from + '>' + m.to; if (!routes.has(k)) routes.set(k, { from: m.from, to: m.to, same: m.same, pcs: 0, moves: [] }); const r = routes.get(k); r.pcs += m.pcs; r.moves.push(m); }
    const sorted = [...routes.values()].sort((a, b) => b.pcs - a.pcs);
    const FIRST = 10, shown = tr.allRoutes ? sorted : sorted.slice(0, FIRST);
    const list = el('div', { class: 'tr-list' });
    list.append(el('div', { class: 'tr-row tr-row-head', 'aria-hidden': 'true' },
      el('span', {}), el('span', { text: 'From → To' }), el('span', { text: 'Zone' }), el('span', { class: 'tr-num', text: 'Pcs' }), el('span', { class: 'tr-num', text: 'Weight' }), el('span', { class: 'tr-num', text: 'Lines' })));
    for (const r of shown) {
      const k = r.from + '>' + r.to, open = tr.open.has(k) || sorted.length === 1;
      r.moves.sort((a, b) => b.pcs - a.pcs || a.cell.category.localeCompare(b.cell.category));
      const g = r.moves.reduce((n, m) => n + m.pieces.reduce((s, p) => s + (p[1] || 0), 0), 0);
      const head = el('button', { type: 'button', class: 'tr-row', 'aria-expanded': String(open), onclick: () => { if (open) tr.open.delete(k); else tr.open.add(k); transferView(); } },
        el('span', { class: 'ma-caret', 'aria-hidden': 'true' }),
        el('span', { class: 'tr-pair' }, el('b', { class: 'tr-from', text: r.from }), el('span', { class: 'tr-arrow', text: '→' }), el('b', { class: 'tr-to', text: r.to })),
        el('span', { class: 'tr-zone' + (r.same ? '' : ' is-cross'), text: r.same ? zones[r.from] : `${zones[r.from] || '?'} → ${zones[r.to] || '?'}` }),
        el('span', { class: 'tr-num tr-pcs', text: nf(r.pcs) }),
        el('span', { class: 'tr-num', text: withCt(g, ctOf(r.moves)) }),
        el('span', { class: 'tr-num', text: nf(r.moves.length) }));
      const card = el('section', { class: 'tr-route' + (open ? ' is-open' : '') }, head);
      if (open) {
        const rows = el('div', { class: 'tr-lines' });
        for (const m of r.moves) {
          const c = m.cell, lk = c.key + '|' + k, lopen = tr.all.has(lk);
          const nb = (b) => { const x = c.branches.find((y) => y[0] === b); return x ? `${x[2]} in stock · norm ${x[1]}` : ''; };
          const line = el('div', { class: 'tr-line' },
            el('div', { class: 'tr-line-what' }, el('b', { text: c.category }), el('span', { text: ` · ${[cellSub(c), c.slab].filter(Boolean).join(' · ')}` }),
              tr.coll === 'all' ? el('span', { class: 'tr-coll', text: c.collection }) : null),
            el('div', { class: 'tr-line-n' }, el('b', { text: nf(m.pcs) + ' pcs' })),
            el('div', { class: 'tr-line-why' }, el('span', { class: 'tr-why-from', text: `${r.from}: ${nb(r.from)}` }), el('span', { class: 'tr-why-to', text: `${r.to}: ${nb(r.to)}` })));
          const extra = (c.pieces[r.from] || []);
          const list2 = lopen ? extra : m.pieces;
          const pcsStrip = el('div', { class: 'tr-pieces' }, ...list2.map((p) => piece(p, r.from, c, m.pieces.includes(p))));
          if (!m.pieces.length) pcsStrip.append(el('p', { class: 'mg-empty', text: 'Its extra pieces were sold today.' }));
          if (extra.length > m.pieces.length) pcsStrip.append(el('button', { type: 'button', class: 'mg-link tr-more', onclick: () => { if (lopen) tr.all.delete(lk); else tr.all.add(lk); transferView(); } },
            lopen ? 'Only the suggested' : `All ${nf(extra.length)} extra in ${r.from}`));
          rows.append(el('div', { class: 'tr-item' }, line, pcsStrip));
        }
        card.append(rows);
      }
      list.append(card);
    }
    if (!sorted.length) list.append(el('p', { class: 'mg-empty', text: 'No transfer matches these filters.' }));
    if (sorted.length > FIRST) list.append(el('button', { type: 'button', class: 'tr-show-all', onclick: () => { tr.allRoutes = !tr.allRoutes; transferView(); } },
      tr.allRoutes ? `Show the ${FIRST} biggest routes only` : `Show all ${nf(sorted.length)} routes`));

    for (const img of host.querySelectorAll('img[data-tag]')) seen.unobserve(img);
    const focusNote = tr.focus ? el('p', { class: 'tr-focus' }, `Showing ${tr.focus}'s routes only. `, el('button', { type: 'button', class: 'mg-link', onclick: () => { tr.focus = ''; transferView(); } }, 'Show all showrooms')) : null;
    host.replaceChildren(top, el('div', { class: 'tr-body' },
      tiles,
      el('div', { class: 'tr-card' }, strip),
      focusNote,
      el('div', { class: 'tr-card tr-card-list' }, list),
      el('p', { class: 'tr-note', text: `Stock ${d.stockDate}. Same norm cell only (category · MFG · design · weight slab; Diamond: product · carat slab); only pieces above a showroom's own norm move. Suggested pieces: the lowest tag numbers (older tags) first.` }),
      borrowNote(d)));
  }

  /* A showroom with no norms of its own in a collection takes MMK's (owner 2026-12-16, build.js NORM_BASE). */
  const borrowNote = (d) => {
    const by = {};
    for (const [coll, m] of Object.entries(d.normsFrom || {})) for (const [b, from] of Object.entries(m)) (by[b + '|' + from] ??= []).push((d.collections.find((c) => c.id === coll) || { title: coll }).title);
    const parts = Object.entries(by).map(([k, colls]) => { const [b, from] = k.split('|'); return `${b} uses ${from}'s norms for ${colls.join(', ')} (no norms of its own yet)`; });
    return parts.length ? el('p', { class: 'mg-summary tr-borrow', text: parts.join('. ') + '.' }) : null;
  };

  /* ── 3D stage of the Order list (owner 2026-12-16: "unique sa eyecatching 3d design") ──────────
     Each showroom is a stacked bar of what it is short: garnet = to buy, gold = coming by Transfer. Click a
     bar to pick that showroom. The Transfer view's coin tray is gone (owner 2026-12-17: compact Transfer). */
  function orderStage(lines, zones, branches) {
    const order = [...branches].sort((a, b) => (zones[a] || '').localeCompare(zones[b] || '') || branches.indexOf(a) - branches.indexOf(b));
    const by = Object.fromEntries(order.map((b) => [b, { buy: 0, inc: 0 }]));
    for (const l of lines) if (by[l.branch]) { by[l.branch].buy += l.buy; by[l.branch].inc += Math.min(l.incoming, l.short); }
    const max = Math.max(1, ...order.map((b) => by[b].buy + by[b].inc));
    const row = el('div', { class: 'st-bars' + (odFirst ? ' is-first' : '') });
    order.forEach((b, i) => {
      const { buy, inc } = by[b], tot = buy + inc, on = od.branch === b;
      const h = Math.max(6, Math.round(150 * tot / max)), cut = tot ? Math.round(100 * buy / tot) : 100;
      row.append(el('button', { type: 'button', class: 'st-col' + (on ? ' is-on' : '') + (inc ? ' has-in' : ''), style: `--i:${i}`, 'aria-pressed': String(on),
        title: `${b}: ${nf(buy)} pcs to buy, ${nf(inc)} come by Transfer. Click to pick ${b}.`, onclick: () => { od.branch = on ? '' : b; orderView(); } },
        el('span', { class: 'st-val' }, el('b', { text: nf(buy) }), inc ? el('small', { text: `+${nf(inc)} coming` }) : null),
        el('span', { class: 'st-bar', style: `--h:${h}px;--cut:${cut}%` }),
        el('span', { class: 'st-code' }, el('b', { text: b }), el('small', { text: zones[b] || '' }))));
    });
    odFirst = false;
    return el('section', { class: 'st-tray st-tray-order', 'aria-label': 'Pieces to buy by showroom' },
      el('div', { class: 'st-head' }, el('div', { class: 'st-title-row' }, el('h2', { text: 'What each showroom has to buy' })),
        el('p', {}, el('i', { class: 'st-key st-key-buy' }), 'To buy', el('i', { class: 'st-key st-key-in' }), 'Comes by Transfer',
          el('span', { text: od.branch ? ` Showing ${od.branch}. Click its bar again to see all.` : ' Click a bar to see one showroom.' }))),
      el('div', { class: 'st-scroll' }, row));
  }

  function piece(p, branch, cell, suggested) {
    const [tag, nw, product, size, carat] = p;
    const img = el('img', { alt: 'Tag ' + tag, 'data-tag': tag, decoding: 'async' });
    const box = el('div', { class: 'mg-photo is-loading' }, img);
    seen.observe(img);
    const it = { tag, branch, nw, collection: cell.collection, category: cell.category, product, mfg: cell.mfg, design: cell.design, size };
    return el('button', { type: 'button', class: 'tr-piece' + (suggested ? ' is-suggested' : ''), onclick: () => open(it, false), title: suggested ? 'Suggested' : 'Also extra' },
      box, el('span', { class: 'tr-piece-tag', text: tag }), el('span', { class: 'tr-piece-nw', text: carat != null ? `${g3(carat)} ct\n${g3(nw)} g` : g3(nw) + ' g' }));
  }

  function transferRows(moves) {
    const rows = [['From', 'To', 'Same zone', 'Collection', 'Category', 'MFG', 'Design', 'Slab', 'Pcs', 'Suggested tags', 'Net g', 'Carat']];
    for (const m of [...moves].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || b.pcs - a.pcs))
      rows.push([m.from, m.to, m.same ? 'yes' : 'no', m.cell.collection, m.cell.category, m.cell.mfg, m.cell.design, m.cell.slab, m.pcs, m.pieces.map((p) => p[0]).join(' '),
        Math.round(m.pieces.reduce((n, p) => n + (Number(p[1]) || 0), 0) * 1000) / 1000,
        m.pieces.some((p) => p[4] != null) ? Math.round(m.pieces.reduce((n, p) => n + (Number(p[4]) || 0), 0) * 1000) / 1000 : '']);
    return rows;
  }

  /* ── Order list (owner 2026-12-16) ──────────────────────────────────────
     What to buy: in every norm cell (category × MFG × design × weight slab), each showroom's shortage
     (norm − stock) less what the Transfer view sends it (same pairing and mode as Transfer). With each
     line: the showroom's net pieces sold in the cell in the last 30 days, and the cell's top vendors by
     net pieces sold in the last 90 days (all showrooms). Gold Plain and PJWS (the sheet's norms). */
  const od = { coll: 'all', branch: '', q: '', group: 'branch', selling: false, open: new Set() };
  let orderHost = null;
  function orderLines() {
    const zones = trData.zones || {}, lines = [];
    for (const c of trData.collections) for (const cell of c.cells) {
      if (od.coll !== 'all' && c.id !== od.coll) continue;
      const { moves } = paired(cell, tr.mode, zones);
      const inc = {};
      for (const m of moves) inc[m.to] = (inc[m.to] || 0) + m.pcs;
      for (const [b, norm, stock] of cell.branches) {
        if (stock >= norm) continue;
        lines.push({ cell, collection: c.title, branch: b, norm, stock, incoming: inc[b] || 0, short: norm - stock, buy: Math.max(0, norm - stock - (inc[b] || 0)),
          sold: cell.sold30?.[b] || 0, vendor: cell.vendors90?.[0]?.[0] || '', vendors: cell.vendors90 || [] });
      }
    }
    return lines;
  }
  function orderView() {
    const host = orderHost, d = trData;
    const every = orderLines();
    const shortAll = every.filter((l) => !od.branch || l.branch === od.branch);   // every short showroom cell, also the ones Transfer fills
    let lines = shortAll.filter((l) => l.buy > 0);
    const all = lines;
    if (od.selling) lines = lines.filter((l) => l.sold > 0);
    if (od.q) lines = lines.filter((l) => od.q.split(/\s+/).every((w) => `${l.cell.category} ${l.cell.mfg} ${l.cell.design} ${l.cell.code || ''} ${l.cell.slab} ${l.vendor} ${l.branch} ${l.collection}`.toLowerCase().includes(w)));
    const sum = (ls, k) => ls.reduce((n, l) => n + l[k], 0);
    const chip = (on, label, click, title) => el('button', { type: 'button', class: 'mg-chip' + (on ? ' is-on' : ''), title, 'aria-pressed': String(on), onclick: click }, label);
    const q = el('input', { type: 'search', placeholder: 'Search category, MFG, design or vendor', value: od.q, autocomplete: 'off' });
    let qt = 0;
    q.addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(() => { od.q = q.value.trim().toLowerCase(); orderView(); host.querySelector('.od-top input[type=search]')?.focus(); }, 300); });
    const bsel = el('select', { 'aria-label': 'Showroom' }, el('option', { value: '' }, 'Showroom: all'), ...d.branches.map((b) => el('option', { value: b, selected: od.branch === b }, 'Showroom: ' + b)));
    bsel.addEventListener('change', () => { od.branch = bsel.value; orderView(); });
    const top = el('div', { class: 'mg-top od-top' },
      el('div', { class: 'mg-search' }, q),
      el('span', { class: 'mg-chips', role: 'group', 'aria-label': 'Collection' },
        chip(od.coll === 'all', 'All', () => { od.coll = 'all'; orderView(); }),
        ...d.collections.map((c) => chip(od.coll === c.id, c.title, () => { od.coll = c.id; orderView(); }))),
      bsel,
      el('span', { class: 'mg-chips', role: 'group', 'aria-label': 'Group by' },
        chip(od.group === 'branch', 'By showroom', () => { od.group = 'branch'; orderView(); }),
        chip(od.group === 'vendor', 'By vendor', () => { od.group = 'vendor'; orderView(); }, 'Grouped by the cell\u2019s top vendor of the last 90 days'),
        chip(od.group === 'category', 'By category', () => { od.group = 'category'; orderView(); })),
      chip(od.selling, 'Only what sells', () => { od.selling = !od.selling; orderView(); }, 'Only lines whose showroom sold in this cell in the last 30 days'),
      el('span', { class: 'mg-chips', role: 'group', 'aria-label': 'Transfer pairing' },
        chip(tr.mode === 'zone', 'Transfer: same zone first', () => { tr.mode = 'zone'; orderView(); }),
        chip(tr.mode === 'any', 'Transfer: anywhere', () => { tr.mode = 'any'; orderView(); })),
      dl(`order-list-${trData.stockDate}`, () => orderRows(lines)));

    const tile = (label, value, sub) => el('div', { class: 'ma-kpi' }, el('div', { class: 'ma-kpi-label', text: label }), el('div', { class: 'ma-kpi-val', text: value }), sub ? el('div', { class: 'ma-kpi-sub', text: sub }) : null);
    const selling = lines.filter((l) => l.sold > 0);
    const tiles = el('div', { class: 'ma-kpis' },
      tile('Pieces to buy', nf(sum(lines, 'buy')), `${nf(lines.length)} lines · ${nf(new Set(lines.map((l) => l.cell)).size)} cells`),
      tile('Short before transfer', nf(sum(shortAll, 'short')), `${nf(sum(shortAll, 'incoming'))} pcs come by transfer`),
      tile('Selling lines', nf(selling.length), `${nf(sum(selling, 'buy'))} pcs where it sold in 30 days`),
      tile('Showrooms', nf(new Set(lines.map((l) => l.branch)).size), od.branch ? od.branch : 'with something to buy'));

    /* groups, biggest first; lines inside: selling first, then most to buy */
    const keyOf = (l) => (od.group === 'branch' ? l.branch : od.group === 'vendor' ? (l.vendor || 'No sale in 90 days') : `${l.cell.category} · ${l.collection}`);
    const groups = new Map();
    for (const l of lines) { const k = keyOf(l); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(l); }
    const sorted = [...groups].sort((a, b) => sum(b[1], 'buy') - sum(a[1], 'buy') || a[0].localeCompare(b[0]));
    const list = el('div', { class: 'tr-routes' });
    for (const [k, ls] of sorted) {
      ls.sort((a, b) => (b.sold > 0) - (a.sold > 0) || b.sold - a.sold || b.buy - a.buy || a.cell.category.localeCompare(b.cell.category));
      const open = od.open.has(k) || sorted.length === 1;
      const head = el('button', { type: 'button', class: 'tr-route-head', 'aria-expanded': String(open), onclick: () => { if (open) od.open.delete(k); else od.open.add(k); orderView(); } },
        el('span', { class: 'ma-caret', 'aria-hidden': 'true' }), el('b', { class: 'tr-from', text: k }),
        od.group === 'branch' && d.zones[k] ? el('span', { class: 'mg-badge', text: d.zones[k] }) : null,
        el('span', { class: 'tr-route-n', text: `${nf(sum(ls, 'buy'))} pcs to buy · ${nf(ls.length)} lines · ${nf(ls.filter((l) => l.sold > 0).length)} selling` }));
      const card = el('section', { class: 'tr-route' + (open ? ' is-open' : '') }, head);
      if (open) {
        const tb = el('tbody', {}, ...ls.map((l) => el('tr', { class: l.sold > 0 ? 'is-selling' : '' },
          od.group !== 'branch' ? el('td', { class: 'od-b', text: l.branch }) : null,
          el('td', {}, el('b', { text: l.cell.category }), el('div', { class: 'od-sub', text: cellSub(l.cell) }),
            od.coll === 'all' ? el('span', { class: 'mg-badge tr-coll', text: l.collection }) : null),
          el('td', { class: 'od-slab', text: l.cell.slab }),
          el('td', { class: 'vs-num', text: nf(l.norm) }), el('td', { class: 'vs-num', text: nf(l.stock) }),
          el('td', { class: 'vs-num', text: l.incoming ? '+' + nf(l.incoming) : '' }),
          el('td', { class: 'vs-num od-buy', text: nf(l.buy) }),
          el('td', { class: 'vs-num', text: l.sold ? nf(l.sold) : '—' }),
          el('td', { class: 'od-v', text: l.vendors.length ? l.vendors.map(([v, n]) => `${v} (${nf(n)})`).join(', ') : '—' }))));
        card.append(el('div', { class: 'vs-wrap od-wrap' }, el('table', { class: 'vs-table od-table' },
          el('thead', {}, el('tr', {}, ...[...(od.group !== 'branch' ? ['Showroom'] : []), 'Category · MFG · Design', 'Slab', 'Norm', 'Stock', 'Transfer in', 'To buy', 'Sold 30d', 'Top vendors, 90 days (pcs)']
            .map((h, i, a) => el('th', { class: ['Norm', 'Stock', 'Transfer in', 'To buy', 'Sold 30d'].includes(h) ? 'vs-num' : 'vs-name-plain', text: h })))), tb)));
      }
      list.append(card);
    }
    if (!sorted.length) list.append(el('p', { class: 'mg-empty', text: 'Nothing to buy for these filters.' }));
    host.replaceChildren(top, el('div', { class: 'tr-body' },
      orderStage(od.selling ? every.filter((l) => l.sold > 0) : every, d.zones || {}, d.branches),
      el('p', { class: 'mg-summary', text: `Stock ${d.stockDate}. To buy = norm − stock − pieces coming by Transfer (${tr.mode === 'zone' ? 'same zone first' : 'anywhere'}). Sold 30d: that showroom, that cell. Top vendors: the cell's net pieces sold in 90 days, all showrooms. Norms: the sheet's (Gold Plain, PJWS); Diamond: the ERP Weight / Carat Norm's pieces per carat slab, joined by master code.` + (all.length !== lines.length ? ` Showing ${nf(lines.length)} of ${nf(all.length)} lines.` : '') }),
      borrowNote(d),
      tiles, list));
  }
  function orderRows(lines) {
    const rows = [['Showroom', 'Collection', 'Category', 'MFG', 'Design', 'Slab', 'Norm', 'Stock', 'Transfer in', 'To buy', 'Sold 30d', 'Top vendor 90d', 'Its pcs 90d', 'Other vendors 90d']];
    for (const l of [...lines].sort((a, b) => a.branch.localeCompare(b.branch) || b.buy - a.buy))
      rows.push([l.branch, l.collection, l.cell.category, l.cell.mfg, l.cell.design, l.cell.slab, l.norm, l.stock, l.incoming, l.buy, l.sold,
        l.vendors[0]?.[0] || '', l.vendors[0]?.[1] || '', l.vendors.slice(1).map(([v, n]) => `${v} (${n})`).join('; ')]);
    return rows;
  }

  /* ── entry: the loader calls show('photos' | 'sold') ───────────────── */
  window.MerchGallery = {
    show(view, mount) {
      host = mount;
      state.view = view === 'sold' ? 'sold' : 'photos';
      if (catalog) { if (!ui || !host.contains(ui.grid)) build(); render(); return; }
      host.innerHTML = '';
      host.append(el('p', { class: 'merch-loader', text: 'Loading pieces…' }));
      loadCatalog().then(() => { build(); render(); })
        .catch((e) => { host.innerHTML = ''; host.append(el('p', { class: 'merch-loader merch-loader-error', text: 'Pieces could not load: ' + e.message })); });
    },
    /* The Order list view, in its own mount (made from the Transfer data). */
    order(mount) {
      orderHost = mount;
      if (trData) { orderView(); return; }
      mount.replaceChildren(el('p', { class: 'merch-loader', text: 'Working out the order list…' }));
      loadTransfer().then(orderView)
        .catch((e) => mount.replaceChildren(el('p', { class: 'merch-loader merch-loader-error', text: 'Order list could not load: ' + e.message })));
    },
    /* The Transfer view, in its own mount. */
    transfer(mount) {
      trHost = mount;
      if (trData) { transferView(); return; }
      mount.replaceChildren(el('p', { class: 'merch-loader', text: 'Working out transfers…' }));
      loadTransfer().then(transferView)
        .catch((e) => mount.replaceChildren(el('p', { class: 'merch-loader merch-loader-error', text: 'Transfers could not load: ' + e.message })));
    },
  };
})();
