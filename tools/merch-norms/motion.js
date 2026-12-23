/* Merch norms (ERP) — motion on every view (owner 2026-12-16: "3d and dinamic look hona chaiye bht acha
 * viewing and experience b hona chaiye"). Loaded once by the page; it only adds, never changes data.
 *
 *   tilt      a tray or a card leans toward the mouse (trays 2.5°, cards 7°), with a soft light following
 *             the pointer on our own trays and cards. Mouse only (not touch), never with reduced motion.
 *   count-up  when a view opens, its headline numbers count up from 0 to their value (0.75 s). Only in
 *             the first 2.5 s after a view opens, so a filter click never makes the numbers wait.
 *             A number someone else changes meanwhile (the Norms app) stops the count at once.
 * The owner asked for this motion, and this laptop's Windows reports "reduce motion": so it runs there too,
 * only gentler (tilt at 60%), as the view's own entrance animations do (gallery.css, overview.css).
 */
(() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const mouse = matchMedia('(hover: hover) and (pointer: fine)');

  /* ── tilt ─────────────────────────────────────────────────────────── */
  /* What is sold's analysis box (#gallery .ma) does not tilt: it is a few thousand px tall, so even 2.5°
     moved its edges by about 80 px and its "What sold, by" dropdown jumped on hover (owner 2026-12-16:
     "analysis vala dropdown zyda move krrha hai hover krne pr"). Its KPI tiles still tilt. */
  const TRAYS = '.st-tray, .ov-tray';
  const TALL = 1200;   // a tray taller than this (px) stays flat: the tilt would move its far edges too much
  /* Over a form control nothing tilts, so a dropdown or a text box never moves under the mouse. */
  const STILL = 'select, input, textarea, option, label, .dl-pair, [role=menu]';
  const CARDS = '.ma-kpi, .mo-card, #gallery .mg-card, .tr-route-head, #root .depth-surface, #root .product-card';
  const OWN = TRAYS + ', .ma-kpi, .mo-card, #gallery .mg-card';   // ours: may carry a light layer
  let cur = null, frame = 0, last = null;
  const reset = (el) => { el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); el.removeAttribute('data-tilt-on'); };
  const paint = () => {
    frame = 0;
    if (!cur || !last) return;
    const r = cur.getBoundingClientRect();
    const x = (last.clientX - r.left) / r.width, y = (last.clientY - r.top) / r.height;
    const max = (cur.matches(TRAYS) ? 2.5 : 7) * (still.matches ? 0.6 : 1);
    cur.style.setProperty('--ry', ((x - 0.5) * 2 * max).toFixed(2) + 'deg');
    cur.style.setProperty('--rx', ((0.5 - y) * 2 * max).toFixed(2) + 'deg');
    cur.style.setProperty('--mx', (x * 100).toFixed(1) + '%');
    cur.style.setProperty('--my', (y * 100).toFixed(1) + '%');
  };
  document.addEventListener('pointermove', (e) => {
    if (!mouse.matches || e.pointerType !== 'mouse') return;
    /* The card under the mouse wins over the tray it sits on. */
    let el = e.target.closest && !e.target.closest(STILL) ? (e.target.closest(CARDS) || e.target.closest(TRAYS)) : null;
    if (el && el.matches(TRAYS) && el.getBoundingClientRect().height > TALL) el = null;
    if (el !== cur) {
      if (cur) reset(cur);
      cur = el;
      if (cur) {
        cur.setAttribute('data-tilt', cur.matches(TRAYS) ? 'tray' : 'card');
        cur.setAttribute('data-tilt-on', '');
        if (cur.matches(OWN) && !cur.querySelector(':scope > .mx-light')) {
          const l = document.createElement('span'); l.className = 'mx-light'; l.setAttribute('aria-hidden', 'true'); cur.append(l);
        }
      }
    }
    last = e;
    if (cur && !frame) frame = requestAnimationFrame(paint);
  }, { passive: true });
  document.addEventListener('pointerleave', () => { if (cur) reset(cur); cur = null; }, true);
  window.addEventListener('blur', () => { if (cur) reset(cur); cur = null; });

  /* ── count-up ─────────────────────────────────────────────────────── */
  const NUMS = '.ma-kpi-val, .mo-card-main, .st-val b, .ov-ival b, #root .stat-number > span';
  let until = Date.now() + 4000;   // the first view of the page
  document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#erp-bar [data-view]')) until = Date.now() + 2500; }, true);
  const seen = new WeakSet();
  const NUM = /\d[\d,]*(?:\.\d+)?/;
  const count = (el) => {
    if (seen.has(el)) return;
    seen.add(el);
    const node = [...el.childNodes].find((n) => n.nodeType === 3 && NUM.test(n.nodeValue));
    if (!node) return;
    const text = node.nodeValue, m = NUM.exec(text), raw = m[0];
    const value = Number(raw.replace(/,/g, '')), digits = (raw.split('.')[1] || '').length;
    if (!Number.isFinite(value) || value === 0) return;
    const grouped = raw.includes(',');
    const fmt = (v) => (grouped ? v.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : v.toFixed(digits));
    const t0 = performance.now(), ms = 750;
    let wrote = null;
    const step = (t) => {
      if (wrote !== null && node.nodeValue !== wrote) return;   // changed by someone else: leave it
      const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      wrote = k < 1 ? text.slice(0, m.index) + fmt(value * e) + text.slice(m.index + raw.length) : text;
      node.nodeValue = wrote;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  const scan = (root) => {
    if (Date.now() > until || !root.querySelectorAll) return;
    if (root.matches && root.matches(NUMS)) count(root);
    for (const el of root.querySelectorAll(NUMS)) count(el);
  };
  new MutationObserver((list) => {
    if (Date.now() > until) return;
    for (const r of list) for (const n of r.addedNodes) if (n.nodeType === 1) scan(n);
  }).observe(document.body, { childList: true, subtree: true });
})();
