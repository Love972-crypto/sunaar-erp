/* Merch norms (/api/stock/merch) — the merch site's stock and norm data, built live from
 * JewelDB's mapping masters (SP_GET_PRODUCT_MAPPING_MASTERS) and the ERP's daily stock
 * snapshots and sales. Read only: nothing here writes to any database.
 *
 *   merchNorms/source.js    the reads (SP + READ ONLY transactions)
 *   merchNorms/tagIndex.js  sold tag → its last stock row, grown one snapshot day at a time
 *   merchNorms/engine.js    keeps the built model ready (memory + files), refreshes in the background
 *   merchNorms/build.js     code → master ID mapping, the dynamic tree, stock records, stock turn
 *   merchNorms/config/      aliases, divisions + slabs + turn numbers, Excel trees, site group fields
 *   merchNorms/photos.js    piece photos (SP_GetStockImages), kept as WebP files in MERCH_CACHE_DIR/photos
 *
 * The model and the tag index are kept as files in MERCH_CACHE_DIR (default backend/var/merch-cache,
 * not in git), so a restart opens from them at once.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../config/db.js';
import { getPool, sql } from '../config/mssql.js';
import { readMasters, readFresh, readStockAndSales, stockDateRange, readOverview, readSalesSums } from './merchNorms/source.js';
import { createOverviewCache, createSalesSumsCache } from './merchNorms/overview.js';
import { createMerchEngine } from './merchNorms/engine.js';
import { createPhotoStore, convertPhoto, photoBytes } from './merchNorms/photos.js';

const CACHE_DIR = process.env.MERCH_CACHE_DIR
    || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'var', 'merch-cache');

const engine = createMerchEngine({
    dir: CACHE_DIR,
    io: {
        fresh: async ({ indexUpTo }) => {
            const [masters, fresh] = await Promise.all([readMasters(await getPool()), readFresh(pool, { indexUpTo })]);
            return { masters, ...fresh };
        },
        old: async (date) => {
            const [masters, { stock, sales, diamondNorms, branches }] = await Promise.all([readMasters(await getPool()), readStockAndSales(pool, { date })]);
            return { masters, stock, sales, diamondNorms, branches };
        },
        dates: () => stockDateRange(pool),
    },
});

/** The built model for a stock date (default: the latest snapshot). */
export const getMerch = (opts) => engine.getMerch(opts);
/** JSON + gzip of 'site-data' | 'current' | 'history' for a stock date, made once per model. */
export const merchPayload = (name, opts) => engine.payload(name, opts);
/** The stock dates a user can pick: first and last snapshot. */
export const merchDates = () => engine.getDates();
/** Loads the kept model, then keeps the latest date fresh (API start; not in tests). */
export const startMerch = (opts) => engine.start(opts);

/* Piece photos, read from JewelDB only when the page asks for a tag. */
let photos = null;
const photoStore = () => photos ??= createPhotoStore({
    dir: path.join(CACHE_DIR, 'photos'),
    fetchPhoto: async (tag) => {
        const r = await (await getPool()).request().input('TagId', sql.NVarChar(50), tag).execute('SP_GetStockImages');
        for (const row of r.recordset || []) {
            const buf = photoBytes(row.IMAGE);
            if (!buf) continue;
            try { return await convertPhoto(buf); } catch { /* bytes that are not a picture: try the next */ }
        }
        return null;
    },
});
/** The WebP file of a tag's photo ('thumb' | 'full'), or null when it has none. */
export const merchPhotoFile = (tag, size) => photoStore().photoFile(tag, size);

/** Stock overview / Stock value sums of a stock date (every location and main category). */
export const merchOverview = createOverviewCache({ read: async (date) => {
    const masters = await getPool().then(readMasters).catch(() => null);   // no JewelDB: no Diamond by product
    return readOverview(pool, { date, masters });
} });

/** What is sold → Compare with: sales of a span of days summed per day × showroom × vendor × main. */
export const merchSalesSums = createSalesSumsCache({ read: (from, to) => readSalesSums(pool, { from, to }) });
