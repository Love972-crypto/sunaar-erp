/* Phone layout probe for browser fixtures (owner request 24-Sep-2026:
   "Mobile me UI ache se align nahi hai ... bariki se Mobile ke layouts ko
   sahi karo").

   One call measures the page a fixture has already opened and fails with
   every alignment defect it finds, so a phone regression is caught by name
   instead of by an owner screenshot:

       import { assertPhoneLayout, sweepPhoneLayout } from './helpers/mobile-probe.mjs';

       // the page is already open at a phone width
       await assertPhoneLayout(page, 'references 390');

       // or: resize through 360 / 390 / 430, re-open the page at each width
       await sweepPhoneLayout(page, 'references', {
           open: async () => { await page.goto(`${base}/customer-references`); await firstRow.waitFor(); },
       });

   Checks (all of them run; the error lists every failure, capped per check):
     overflow   the document never scrolls sideways
                (document.scrollingElement.scrollWidth <= innerWidth), and
                neither does the Shell's page body (.ax-screen-body) or any
                other horizontal scroller that is not marked intentional.
     edges      no visible element reaches past the left or right edge of the
                viewport, unless it sits inside an intentional scroller. A
                decoration clipped by its own card (e.g. .ax-stat-wash) is
                fine; a CONTROL cut off by an overflow:hidden box is not.
     rows       in every toolbar / action / field row, controls that share a
                line share their top edge and their height (1px tolerance)
                and do not overlap: a 36px field beside a 44px button, a
                hint that pushes one field down, or a search running under
                the Filters button beside it, fails.
     tiles      Stat / KPI tiles on one line of a tile grid have one height
                (and one width, unless a tile deliberately spans the row).
     floating   after scrolling the page to the bottom, no floating or pinned
                bar (Filters FAB, phone action bar, bottom nav, anything
                position:fixed) covers the last focusable element, and no two
                of them cover each other.
     touch      on a touch screen (pointer: coarse, i.e. a context created
                with hasTouch: true) every tappable element is at least 44px
                high and 44px wide, including one scrolled above the
                viewport. Inline links inside running text are exempt (WCAG
                2.5.5 inline exception); a link that is the whole text of its
                box is not running text.

   Intentional scrollers: an element carrying the attribute
   data-phone-scroller (PHONE_SCROLLER_ATTR) is a deliberate sideways
   scroller - a wide table in its own card, a chip rail. Its content may run
   past the viewport; the scroller itself may not. The design system's own
   tab rail (.ax-tabs), kanban and chart-table count as intentional too.

   Ignored: hidden / display:none / visibility:hidden / opacity:0 elements,
   sr-only text (.sr-only, .ax-sr, clipped 1px boxes), anything under
   [inert], anything a clip box hides vertically (a collapsed list card's
   body), and whatever the caller lists in `ignore`. The floating check does
   not count dialogs, scrims or toasts as pinned bars; run the probe with no
   dialog open.

   Options (all optional):
     ignore      CSS selectors whose elements (and descendants) are skipped by
                 every check.
     scrollers   extra CSS selectors treated as intentional scrollers.
     rows        extra CSS selectors treated as control rows.
     tiles       extra CSS selectors treated as tile grids.
     touch       true / false; default: the page's own (pointer: coarse).
     touchIgnore CSS selectors exempt from the touch-target check only.
     checks      subset of ['overflow','edges','rows','tiles','floating','touch'].
     maxPerCheck failures listed per check (default 12).
   The result (probePhoneLayout) is { label, width, height, touch, failures,
   counts }; assertPhoneLayout throws when failures is non-empty and returns
   the result otherwise, and pushes it to `options.results` when given. */

export const PHONE_SCROLLER_ATTR = 'data-phone-scroller';
export const PHONE_WIDTHS = Object.freeze([360, 390, 430]);
/* Real phone heights for those widths (Galaxy S-class, iPhone 14, iPhone Pro Max). */
export const PHONE_HEIGHTS = Object.freeze({ 360: 780, 390: 844, 430: 932 });
export const TOUCH_TARGET_PX = 44;
export const ALL_CHECKS = Object.freeze(['overflow', 'edges', 'rows', 'tiles', 'floating', 'touch']);

/* Rows whose controls must share a top edge and a height. */
export const ROW_SELECTORS = Object.freeze([
    '.ax-appbar',
    '.ax-appbar-tools',
    '.ax-pagehead-actions',
    '.ax-inline-actions',
    '.ax-actionbar',
    '.ax-toolbar',
    '.ax-modal-foot',
    '.ax-drawer-foot',
    '.ax-field-grid',
    '[data-phone-row]',
]);

/* Grids of equal Stat / KPI tiles. */
export const TILE_SELECTORS = Object.freeze([
    '.ax-field-grid',
    '[data-phone-tiles]',
]);

/* The design system's own deliberate sideways scrollers. */
export const INTENTIONAL_SCROLLERS = Object.freeze([
    `[${PHONE_SCROLLER_ATTR}]`,
    '.ax-tabs',
    '.ax-kanban',
    '.ax-chart-table',
]);

/* Runs inside the page. Self-contained: page.evaluate serialises it. */
const probeInPage = async (opts) => {
    const TOL = 1;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const failures = [];
    const counts = { elements: 0, rows: 0, rowLines: 0, tileLines: 0, touchTargets: 0, floating: 0 };
    const perCheck = {};
    const add = (check, detail) => {
        perCheck[check] = (perCheck[check] || 0) + 1;
        if (perCheck[check] <= opts.maxPerCheck) failures.push({ check, detail });
        else if (perCheck[check] === opts.maxPerCheck + 1) failures.push({ check, detail: '(more failures of this kind not listed)' });
    };
    const want = (check) => opts.checks.includes(check);
    const px = (value) => Math.round(value * 10) / 10;

    const ignoreSel = opts.ignore.join(', ');
    const scrollerSel = opts.scrollers.join(', ');
    const touchIgnoreSel = opts.touchIgnore.join(', ');
    const safeClosest = (el, sel) => {
        if (!sel) return null;
        try { return el.closest(sel); } catch { return null; }
    };
    const describe = (el) => {
        if (!el || !el.tagName) return String(el);
        const tag = el.tagName.toLowerCase();
        const id = el.id ? `#${el.id}` : '';
        const cls = typeof el.className === 'string' && el.className.trim()
            ? `.${el.className.trim().split(/\s+/).slice(0, 3).join('.')}` : '';
        const name = el.getAttribute('aria-label') || (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
        return `${tag}${id}${cls}${name ? ` "${name.slice(0, 40)}"` : ''}`;
    };
    const isSrOnly = (el) => {
        if (safeClosest(el, '.sr-only, .ax-sr, .visually-hidden')) return true;
        const cs = getComputedStyle(el);
        if (cs.position === 'absolute' && /rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(cs.clip)) return true;
        const r = el.getBoundingClientRect();
        return r.width <= 1 && r.height <= 1;
    };
    /* A dialog's scrim covers the page on purpose; when one is open the probe
       measures the dialog only if the caller did not ignore it. */
    const isShown = (el) => {
        if (el.closest('[inert]')) return false;
        if (typeof el.checkVisibility === 'function'
            && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    };
    /* Page roots are filled in below. A clip inside the page that hides a
       child VERTICALLY (a collapsed list card's body, 0fr + overflow:hidden; a
       short inner scroller) hides it by design. A child pushed out SIDEWAYS
       past a clip is not hidden by design - it is cut off - so the edges
       check still reports it. */
    const pageRootSet = new Set();
    const clipCache = new Map();
    const clipsContent = (node) => {
        if (!clipCache.has(node)) {
            const cs = getComputedStyle(node);
            clipCache.set(node, cs.overflowX !== 'visible' || cs.overflowY !== 'visible');
        }
        return clipCache.get(node);
    };
    const clippedAway = (el) => {
        const r = el.getBoundingClientRect();
        for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
            if (pageRootSet.has(node)) return false;
            if (!clipsContent(node)) continue;
            const c = node.getBoundingClientRect();
            const h = Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top);
            if (h <= 0) return true;
        }
        return false;
    };
    const skip = (el) => Boolean(safeClosest(el, ignoreSel)) || !isShown(el) || isSrOnly(el) || clippedAway(el);

    const INTERACTIVE = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, '
        + '[role="button"], [role="link"], [role="tab"], [role="radio"], [role="checkbox"], [role="switch"], '
        + '[role="combobox"], [role="menuitem"], [role="option"], [tabindex]:not([tabindex="-1"])';
    const isInteractive = (el) => el.matches(INTERACTIVE);

    /* The page's own vertical scroll roots: sideways overflow there IS page
       overflow, never an intentional scroller. */
    const pageRoots = new Set([document.scrollingElement, document.documentElement, document.body,
        ...document.querySelectorAll('.ax-screen-body, [data-page-scroller]')].filter(Boolean));
    pageRoots.forEach((root) => pageRootSet.add(root));
    const pageScroller = [...document.querySelectorAll('.ax-screen-body')].find((el) => isShown(el)
        && el.scrollHeight > el.clientHeight + TOL) || document.scrollingElement;

    const all = [...document.body.querySelectorAll('*')].filter((el) => !['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'LINK', 'META'].includes(el.tagName)
        && !(el.ownerSVGElement));
    const shown = all.filter((el) => !skip(el));
    counts.elements = shown.length;

    /* ── overflow ─────────────────────────────────────────────────────── */
    if (want('overflow')) {
        const doc = document.scrollingElement;
        if (doc.scrollWidth > vw) add('overflow', `document scrolls sideways: scrollWidth ${doc.scrollWidth} > innerWidth ${vw}`);
        for (const root of pageRoots) {
            if (root === doc || root === document.documentElement || root === document.body) continue;
            if (!isShown(root)) continue;
            if (root.scrollWidth > root.clientWidth + TOL) {
                add('overflow', `page body ${describe(root)} scrolls sideways by ${root.scrollWidth - root.clientWidth}px`);
            }
        }
        for (const el of shown) {
            if (pageRoots.has(el) || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) continue;
            const cs = getComputedStyle(el);
            if (!['auto', 'scroll'].includes(cs.overflowX)) continue;
            if (el.scrollWidth <= el.clientWidth + TOL) continue;
            if (safeClosest(el, scrollerSel)) continue;
            add('overflow', `unmarked sideways scroller ${describe(el)} (${el.scrollWidth} > ${el.clientWidth}); mark a deliberate one with ${opts.scrollerAttr}`);
        }
    }

    /* ── edges ────────────────────────────────────────────────────────── */
    if (want('edges')) {
        const reported = [];
        const clipAncestor = (el) => {
            for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
                if (pageRoots.has(node)) return null;
                const cs = getComputedStyle(node);
                if (cs.overflowX !== 'visible') return node;
            }
            return null;
        };
        for (const el of shown) {
            const r = el.getBoundingClientRect();
            if (r.right <= vw + TOL && r.left >= -TOL) continue;
            if (reported.some((outer) => outer.contains(el))) continue;
            if (safeClosest(el, scrollerSel)) {
                /* Inside a deliberate scroller: only the scroller's own box counts. */
                const scroller = safeClosest(el, scrollerSel);
                const sr = scroller.getBoundingClientRect();
                if (sr.right <= vw + TOL && sr.left >= -TOL) continue;
            }
            const clip = clipAncestor(el);
            if (clip) {
                const cr = clip.getBoundingClientRect();
                const clipInside = cr.right <= vw + TOL && cr.left >= -TOL;
                if (clipInside && !isInteractive(el)) continue;
                if (clipInside) {
                    reported.push(el);
                    add('edges', `${describe(el)} is cut off by ${describe(clip)} (spans ${px(r.left)}..${px(r.right)} of ${vw})`);
                    continue;
                }
            }
            reported.push(el);
            add('edges', `${describe(el)} spans ${px(r.left)}..${px(r.right)}, past the ${vw}px viewport`);
        }
    }

    /* Controls that make up a row: the field's own box, not its clear / caret. */
    const CONTROL = 'button, a.ax-btn, a[role="button"], input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), select, [role="combobox"]';
    const FIELD_PARTS = '.ax-search, .ax-field-box, .ax-combo-control, .ax-select-control, .ax-ms';
    const FIELD_MAIN = '.ax-field-input, .ax-search input, .ax-ms-control';
    const rowControls = (row) => [...row.querySelectorAll(CONTROL)].filter((el) => {
        if (skip(el)) return false;
        if (el.closest(FIELD_PARTS) && !el.matches(FIELD_MAIN)) return false;
        if (el.closest('[role="dialog"]') && !row.closest('[role="dialog"]')) return false;
        if (el.closest('.ax-segmented') && el.closest('.ax-segmented') !== row) {
            /* A segmented control is measured by its track, below. */
            return false;
        }
        return true;
    });
    /* Group boxes into visual lines: boxes whose vertical ranges overlap by
       more than half of the shorter one share a line. */
    const toLines = (items) => {
        const sorted = [...items].sort((a, b) => a.r.top - b.r.top);
        const lines = [];
        for (const item of sorted) {
            const line = lines.find((candidate) => candidate.some((other) => {
                const overlap = Math.min(other.r.bottom, item.r.bottom) - Math.max(other.r.top, item.r.top);
                return overlap > Math.min(other.r.height, item.r.height) / 2;
            }));
            if (line) line.push(item);
            else lines.push([item]);
        }
        return lines;
    };

    /* ── rows ─────────────────────────────────────────────────────────── */
    if (want('rows')) {
        const rows = [...document.querySelectorAll(opts.rows.join(', '))].filter((row) => !skip(row));
        const outermost = rows.filter((row) => !rows.some((other) => other !== row && other.contains(row)));
        counts.rows = outermost.length;
        for (const row of outermost) {
            const items = rowControls(row).map((el) => ({ el, r: el.getBoundingClientRect() }));
            /* A segmented control's track stands in for its segments. */
            for (const track of row.querySelectorAll('.ax-segmented')) {
                if (!skip(track)) items.push({ el: track, r: track.getBoundingClientRect(), track: true });
            }
            for (const line of toLines(items)) {
                if (line.length < 2) continue;
                counts.rowLines += 1;
                /* A track's segments sit inside it; compare the segment height with the others. */
                const boxes = line.map((item) => {
                    if (!item.track) return item;
                    const seg = [...item.el.querySelectorAll('button, [role="radio"]')].find((node) => !skip(node));
                    return seg ? { el: seg, r: seg.getBoundingClientRect() } : item;
                });
                const tops = boxes.map((item) => item.r.top);
                const heights = boxes.map((item) => item.r.height);
                const topSpread = Math.max(...tops) - Math.min(...tops);
                const heightSpread = Math.max(...heights) - Math.min(...heights);
                if (topSpread > TOL || heightSpread > TOL) {
                    add('rows', `${describe(row)}: controls on one line differ (top spread ${px(topSpread)}px, height spread ${px(heightSpread)}px): `
                        + boxes.map((item) => `${describe(item.el)} @${px(item.r.top)} h${px(item.r.height)}`).join(' | '));
                }
                /* Controls on one line never lie on top of each other: a
                   search that kept its 200px minimum ran 54px under the
                   in-bar Filters button with the same top and height. */
                const byLeft = [...boxes].sort((a, b) => a.r.left - b.r.left);
                for (let k = 1; k < byLeft.length; k += 1) {
                    const prev = byLeft[k - 1];
                    const next = byLeft[k];
                    if (prev.el.contains(next.el) || next.el.contains(prev.el)) continue;
                    const overlap = prev.r.right - next.r.left;
                    if (overlap > TOL) {
                        add('rows', `${describe(row)}: ${describe(prev.el)} [${px(prev.r.left)}..${px(prev.r.right)}] runs ${px(overlap)}px under ${describe(next.el)} [${px(next.r.left)}..${px(next.r.right)}]`);
                    }
                }
            }
        }
    }

    /* ── tiles ────────────────────────────────────────────────────────── */
    if (want('tiles')) {
        const grids = [...document.querySelectorAll(opts.tiles.join(', '))].filter((grid) => !skip(grid));
        for (const grid of grids) {
            const tiles = [...grid.children].filter((child) => !skip(child)
                && (child.matches('.ax-stat, .ax-stat-pick, [data-phone-tile]') || child.querySelector(':scope > .ax-stat')));
            if (tiles.length < 2) continue;
            /* The visible card: a clickable tile (.ax-stat-pick) draws its Stat inside. */
            const items = tiles.map((el) => {
                const card = el.matches('.ax-stat') ? el : (el.querySelector(':scope > .ax-stat') || el);
                return { el, r: card.getBoundingClientRect() };
            });
            const gridWidth = grid.getBoundingClientRect().width;
            for (const line of toLines(items)) {
                if (line.length < 2) continue;
                counts.tileLines += 1;
                const heights = line.map((item) => item.r.height);
                const heightSpread = Math.max(...heights) - Math.min(...heights);
                const tops = line.map((item) => item.r.top);
                const topSpread = Math.max(...tops) - Math.min(...tops);
                const widths = line.filter((item) => item.r.width < gridWidth - TOL).map((item) => item.r.width);
                const widthSpread = widths.length > 1 ? Math.max(...widths) - Math.min(...widths) : 0;
                if (heightSpread > TOL || topSpread > TOL || widthSpread > TOL) {
                    add('tiles', `${describe(grid)}: tiles on one line are not equal (height spread ${px(heightSpread)}px, top spread ${px(topSpread)}px, width spread ${px(widthSpread)}px)`);
                }
            }
        }
    }

    /* ── floating ─────────────────────────────────────────────────────── */
    if (want('floating')) {
        const before = pageScroller.scrollTop;
        pageScroller.scrollTop = pageScroller.scrollHeight;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const isOverlay = (el) => Boolean(el.closest('[role="dialog"], .ax-overlay, .ax-scrim, .ax-drawer-scrim, .ax-toast-region, [data-rht-toaster], [role="status"], [role="alert"]'));
        const PINNED = '.ax-fab, .ax-actionbar, .ax-bottomnav, [data-floating]';
        const floating = [...new Set([
            ...document.querySelectorAll(PINNED),
            ...[...document.body.querySelectorAll('*')].filter((el) => getComputedStyle(el).position === 'fixed'),
        ])].filter((el) => !skip(el) && !isOverlay(el))
            /* One entry per bar: a fixed child of a pinned bar is the bar. */
            .filter((el) => !(el.parentElement && el.parentElement.closest(PINNED)));
        counts.floating = floating.length;
        const focusables = [...pageScroller.querySelectorAll(INTERACTIVE)].filter((el) => !skip(el)
            && !el.disabled && !floating.some((bar) => bar.contains(el)));
        const lastInDom = focusables.at(-1);
        const lowest = focusables.reduce((best, el) => (!best || el.getBoundingClientRect().bottom > best.getBoundingClientRect().bottom ? el : best), null);
        const overlapArea = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
            * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        for (const target of [...new Set([lastInDom, lowest].filter(Boolean))]) {
            const tr = target.getBoundingClientRect();
            for (const bar of floating) {
                const br = bar.getBoundingClientRect();
                if (overlapArea(tr, br) > 1) {
                    add('floating', `${describe(bar)} covers the last focusable ${describe(target)} after scrolling to the bottom (${px(tr.top)}..${px(tr.bottom)} vs ${px(br.top)}..${px(br.bottom)})`);
                }
            }
        }
        for (let i = 0; i < floating.length; i += 1) {
            for (let j = i + 1; j < floating.length; j += 1) {
                const a = floating[i];
                const b = floating[j];
                if (a.contains(b) || b.contains(a)) continue;
                if (overlapArea(a.getBoundingClientRect(), b.getBoundingClientRect()) > 1) {
                    add('floating', `${describe(a)} overlaps ${describe(b)}`);
                }
            }
        }
        pageScroller.scrollTop = before;
    }

    /* ── touch ────────────────────────────────────────────────────────── */
    const touch = opts.touch === null ? window.matchMedia('(pointer: coarse)').matches : Boolean(opts.touch);
    /* Parked off-screen on purpose: a box positioned or translated out of
       view until it is focused. A box in the flow that lies above the
       viewport has only been scrolled away. */
    const parked = (el) => {
        const cs = getComputedStyle(el);
        return ['absolute', 'fixed'].includes(cs.position) || (cs.transform && cs.transform !== 'none');
    };
    /* Running text: the link's box also holds words that are not the link. */
    const inRunningText = (a) => {
        const parent = a.parentElement;
        if (!parent) return false;
        const own = (a.textContent || '').trim();
        const rest = (parent.textContent || '').replace(a.textContent || '', '').trim();
        return rest.length > 0 && own.length > 0;
    };
    if (want('touch') && touch) {
        for (const el of shown) {
            if (!isInteractive(el)) continue;
            if (safeClosest(el, touchIgnoreSel)) continue;
            /* Inline links inside running text are exempt (WCAG 2.5.5). A link
               that is the whole text of its box - a figure standing alone
               in a cell, like the vendor Ageing counts - is a control, not
               running text, and is measured. */
            if (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && inRunningText(el)) continue;
            /* A nested interactive element inside a control (a tabindex span in
               a button) is covered by that control's target. */
            if (el.parentElement && el.parentElement.closest('button, a[href], [role="button"], [role="link"], [role="tab"], [role="option"], [role="menuitem"]')) continue;
            let box = el;
            if (el.matches('input[type="checkbox"], input[type="radio"]')) box = el.closest('label') || el;
            const r = box.getBoundingClientRect();
            /* Parked off-screen until focused (a "Skip to content" link). A
               target merely scrolled above the viewport is still measured:
               the fixtures often probe a page already scrolled down, and the
               norms "Add" button (36px) passed that way. */
            if (r.right <= 0 || (r.bottom <= 0 && parked(box))) continue;
            counts.touchTargets += 1;
            if (r.height < opts.touchTarget - 0.5 || r.width < opts.touchTarget - 0.5) {
                add('touch', `${describe(el)} is ${px(r.width)}x${px(r.height)}, under ${opts.touchTarget}x${opts.touchTarget}`);
            }
        }
    }

    return { width: vw, height: vh, touch, failures, counts };
};

/** Measures the page as it is now. Never throws for a layout defect. */
export const probePhoneLayout = async (page, label = '', options = {}) => {
    const opts = {
        ignore: options.ignore || [],
        scrollers: [...INTENTIONAL_SCROLLERS, ...(options.scrollers || [])],
        rows: [...ROW_SELECTORS, ...(options.rows || [])],
        tiles: [...TILE_SELECTORS, ...(options.tiles || [])],
        touch: options.touch === undefined ? null : Boolean(options.touch),
        touchIgnore: options.touchIgnore || [],
        checks: options.checks || [...ALL_CHECKS],
        maxPerCheck: options.maxPerCheck || 12,
        touchTarget: TOUCH_TARGET_PX,
        scrollerAttr: PHONE_SCROLLER_ATTR,
    };
    /* Fonts change widths; measure the settled page. */
    await page.evaluate(async () => { await document.fonts?.ready; });
    const result = await page.evaluate(probeInPage, opts);
    return { label, ...result };
};

/** Fails with every defect the probe found; returns the result otherwise. */
export const assertPhoneLayout = async (page, label = '', options = {}) => {
    const result = await probePhoneLayout(page, label, options);
    if (Array.isArray(options.results)) options.results.push(result);
    if (result.failures.length) {
        const lines = result.failures.map((failure) => `  [${failure.check}] ${failure.detail}`);
        throw new Error(`Phone layout ${label || ''} at ${result.width}x${result.height}${result.touch ? ' (touch)' : ''}: `
            + `${result.failures.length} failure(s)\n${lines.join('\n')}`);
    }
    return result;
};

/** Resizes through `widths` (default 360 / 390 / 430), calls `open(width)`
 *  at each so the page settles at that width, then asserts the layout.
 *  Returns the per-width results. */
export const sweepPhoneLayout = async (page, label, { widths = PHONE_WIDTHS, open, ...options } = {}) => {
    const results = [];
    for (const width of widths) {
        await page.setViewportSize({ width, height: PHONE_HEIGHTS[width] || 844 });
        if (open) await open(width);
        results.push(await assertPhoneLayout(page, `${label} ${width}`, options));
    }
    return results;
};
