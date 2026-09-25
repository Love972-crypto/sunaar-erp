/* One-line labels on a phone (owner decision 25-Sep-2026, "UI bahut hi achha
   ho": on a phone no tile or field label wraps to two lines or looks cramped).

       import { assertOneLineLabels } from './helpers/label-lines.mjs';
       await assertOneLineLabels(page, 'Home 360');

   Measures every visible Stat label (.ax-stat-eyebrow), field label
   (.ax-field-label) and card fact label (.ax-list-fact-k) under `scope`
   (default #main-content), plus any `extra` selectors, and fails with each
   one that takes more than one line or is cut off with "…". Lines are counted
   from the label's own text boxes, so padding never counts; a Stat label must
   also be exactly one line high (its box height equals its line height).
   Visually hidden text (a clipped 1px box, .sr-only) and a collapsed card's
   body are skipped. `wrappedLabels` returns the list without throwing. */

export const LABEL_SELECTORS = Object.freeze(['.ax-stat-eyebrow', '.ax-field-label', '.ax-list-fact-k']);

export const wrappedLabels = async (page, { scope = '#main-content', extra = [] } = {}) => {
    await page.evaluate(async () => { await document.fonts?.ready; });
    return page.evaluate(({ scope: rootSelector, selectors }) => {
        const root = document.querySelector(rootSelector) || document.body;
        const selector = selectors.join(', ');
        const out = [];
        const tiny = (el) => {
            const rect = el.getBoundingClientRect();
            return rect.width <= 1.5 || rect.height <= 1.5;
        };
        for (const el of root.querySelectorAll(selector)) {
            if (el.parentElement?.closest(selector)) continue;
            if (el.closest('.sr-only, [inert], [hidden]')) continue;
            if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
            const card = el.closest('.ax-list-card');
            if (card && card.getAttribute('data-open') !== 'true' && el.closest('.ax-list-body')) continue;
            const box = el.getBoundingClientRect();
            if (box.width < 2 || box.height < 2) continue;
            const style = getComputedStyle(el);
            let lineHeight = parseFloat(style.lineHeight);
            if (!Number.isFinite(lineHeight)) lineHeight = parseFloat(style.fontSize) * 1.2;
            const tops = [];
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                if (!node.textContent.trim()) continue;
                const parent = node.parentElement;
                if (parent.closest('.sr-only') || tiny(parent)) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                for (const rect of range.getClientRects()) if (rect.width > 1) tops.push(rect.top);
            }
            if (!tops.length) continue;
            tops.sort((a, b) => a - b);
            let lines = 1;
            for (let i = 1; i < tops.length; i += 1) if (tops[i] - tops[i - 1] > lineHeight / 2) lines += 1;
            const cut = style.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1;
            const tall = el.matches('.ax-stat-eyebrow') && box.height > lineHeight + 1;
            if (lines > 1 || cut || tall) {
                const visible = [];
                const shown = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
                for (let node = shown.nextNode(); node; node = shown.nextNode()) {
                    if (!node.parentElement.closest('.sr-only') && !tiny(node.parentElement)) visible.push(node.textContent);
                }
                out.push({
                    label: visible.join('').replace(/\s+/g, ' ').trim(),
                    lines,
                    cut,
                    height: Math.round(box.height),
                    lineHeight,
                    width: Math.round(box.width),
                    section: el.closest('section[id]')?.id || null,
                });
            }
        }
        return out;
    }, { scope, selectors: [...LABEL_SELECTORS, ...extra] });
};

export const assertOneLineLabels = async (page, label = '', options = {}) => {
    const wrapped = await wrappedLabels(page, options);
    if (wrapped.length) {
        const width = await page.evaluate(() => innerWidth);
        throw new Error(`Labels not on one line ${label} at ${width}px: ${wrapped.length}\n${wrapped
            .map((row) => `  "${row.label}" ${row.cut ? 'cut off with …' : `${row.lines} lines, ${row.height}px for a ${row.lineHeight}px line`}${row.section ? ` (#${row.section})` : ''}`)
            .join('\n')}`);
    }
    return wrapped;
};
