/* Merch norms — the tag index: for every tag id ever in a stock snapshot, its latest stock row.
 *
 * Sales carry no codes, so each sold tag is traced by tag id to its last stock row (which carries
 * the NAME-CODE text). Doing that in one query scans every snapshot (6 M+ rows, 7–15 s). The answer
 * only changes when a new snapshot day comes, so the index is kept (memory + a file) and grows one
 * day at a time (source.js readFresh → about 0.3 s a day).
 *
 * Pure: no database, no files. engine.js keeps and stores it.
 */

export const SALES_COLUMNS = ['date', 'tag', 'qty', 'nw', 'branch', 'main', 'snap', 'category', 'product', 'gender', 'mfg', 'design', 'size', 'vendor', 'carat'];
const UNTRACED = ['', '', '', '', '', '', ''];
/* File version: 2 added Size (for the sold tags' cards). A file of another version is not read, so
   the index is built again whole. */
const VERSION = 2;

/** { upTo: last snapshot day held, tags: Map(tag id → [snap, category, product, gender, mfg, design, size]) } */
export const createTagIndex = () => ({ upTo: null, tags: new Map() });

/** Adds chunk rows [tag, snap, category, product, gender, mfg, design, size]; the newer (or same) day wins. */
export function mergeChunk(index, rows) {
    for (const r of rows) {
        const cur = index.tags.get(r[0]);
        if (!cur || r[1] >= cur[0]) index.tags.set(r[0], r.slice(1));
    }
    return index;
}

/**
 * Sales lines (source.js readFresh) → the sales rows build.js reads, as the old trace query gave
 * them: each line plus the tag's last stock row up to the index day, or blanks when the tag was
 * never in stock. Line: [date, tag, qty, nw, branch, main, (tag id as stored, when trimming changed it)].
 */
export function traceSales(lines, index) {
    const rows = lines.rows.map((l) => {
        /* A line is [date, tag, qty, nw, branch, main, trace key?, vendor?] (older lines end after main
           or after the key); the vendor is the sales report's own and is known for every line. */
        const key = l[6] || l[1];
        const hit = key ? index.tags.get(key) : undefined;
        return [l[0], l[1], l[2], l[3], l[4], l[5], ...(hit ?? UNTRACED), ...(hit && hit.length < UNTRACED.length ? [''] : []), l[7] ?? '', l[8] ?? ''];
    });
    return { to: lines.to, from: lines.from, pulledAt: lines.pulledAt, columns: SALES_COLUMNS, rows };
}

export const indexToJson = (index) => JSON.stringify({ v: VERSION, upTo: index.upTo, rows: Array.from(index.tags, ([tag, v]) => [tag, ...v]) });

export function indexFromJson(text) {
    const j = JSON.parse(text);
    if (j.v !== VERSION) throw new Error(`tag index file version ${j.v ?? 1}, need ${VERSION}`);
    const index = createTagIndex();
    index.upTo = j.upTo ?? null;
    for (const r of j.rows || []) index.tags.set(r[0], r.slice(1));
    return index;
}
