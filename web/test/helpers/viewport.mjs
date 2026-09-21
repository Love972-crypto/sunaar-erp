/* The one viewport breakpoint the tests read (OWNER_DECISIONS_2026-09-14.md,
   tenth batch: "one shared viewport hook serves the three fixtures"; ref
   CLEANUP-R4-G2-FU2).

   The app's single shared viewport hook is
   web/src/components/shared/useCompactView.js: COMPACT_QUERY is the one
   definition of "compact" in the product, and useCompactView() is the one
   hook that reads it (SalesReportingFilters, ShowroomTargetTable, the Main
   Dashboard, the Sales Dashboard and main.jsx all call it).

   This helper does NOT restate that breakpoint. It reads COMPACT_QUERY out of
   the hook's own source and derives the pixel widths from it, so a fixture
   that asks "is this width the phone layout?" and the component that decides
   the phone layout can never drift apart. Change the hook and every fixture
   follows; change nothing here.

   The source is parsed rather than imported because the hook imports React,
   and the fixtures that need this run under plain node with no bundler. */
import fs from 'node:fs';

const ROOT_FONT_SIZE = 16; // the app's root font size; rem in the query are px at this scale

const hookSource = fs.readFileSync(new URL('../../src/components/shared/useCompactView.js', import.meta.url), 'utf8');

/** The app's own compact media query, read from the shared hook. */
export const COMPACT_QUERY = (() => {
    const match = /export const COMPACT_QUERY = '([^']+)';/.exec(hookSource);
    if (!match) {
        throw new Error('web/src/components/shared/useCompactView.js no longer exports COMPACT_QUERY — '
            + 'the shared viewport hook moved, so this helper must follow it rather than restate a breakpoint.');
    }
    return match[1];
})();

/** Widest viewport that is still the compact (phone) layout: 767. */
export const COMPACT_MAX_WIDTH = (() => {
    const match = /max-width:\s*([0-9.]+)(rem|px)\s*\)/.exec(COMPACT_QUERY);
    if (!match) throw new Error(`Cannot read a max-width out of the shared compact query "${COMPACT_QUERY}".`);
    const value = Number(match[1]) * (match[2] === 'rem' ? ROOT_FONT_SIZE : 1);
    if (!Number.isInteger(value)) throw new Error(`The shared compact query "${COMPACT_QUERY}" is not a whole number of pixels.`);
    return value;
})();

/** Narrowest viewport that gets the full (table) layout: 768. */
export const COMPACT_BREAKPOINT = COMPACT_MAX_WIDTH + 1;

/** Whether a viewport width renders the compact layout. */
export const isCompactWidth = (width) => Number(width) <= COMPACT_MAX_WIDTH;

/** The width ladder every responsive fixture walks (AGENTS rule 11, plus
 *  1920 for the widest showroom monitor). */
export const WIDTHS = Object.freeze([360, 390, 430, COMPACT_BREAKPOINT, 1024, 1280, 1440, 1920]);

/** A window stub that answers the shared compact query for `width`.
 *  matchMedia answers only that query: anything else is a different question
 *  and must not silently read as "compact". */
export const viewportWindowStub = (width) => ({
    innerWidth: width,
    matchMedia: (query) => ({
        media: query,
        matches: query === COMPACT_QUERY ? isCompactWidth(width) : false,
        addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    }),
    addEventListener() {}, removeEventListener() {},
});

/** Runs `fn` with globalThis.window stubbed at `width`, then puts the real
 *  globalThis.window back (or removes it again when there was none), so no
 *  other render in the same file sees the stub. */
export const withViewport = (width, fn) => {
    const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    const previous = globalThis.window;
    globalThis.window = viewportWindowStub(width);
    try {
        return fn();
    } finally {
        if (had) globalThis.window = previous;
        else delete globalThis.window;
    }
};
