/* Pulls the mapping masters, one day's stock and the year's sales from the VPS.  READ ONLY.
 *
 * The reads are the ERP's own (backend/src/services/merchNorms/source.js): that file's text goes
 * to the server's `node` over ssh on stdin, with the server's own database connections. Nothing
 * is written on the server, nothing is changed in either database, and the server's .env stays
 * there.
 *
 *   masters  EXEC dbo.SP_GET_PRODUCT_MAPPING_MASTERS
 *   stock    inventory.stock_snapshots for one snapshot_date (BEGIN READ ONLY)
 *   sales    sales.transactions in (date − 1 year, date], each sold tag traced by tag id to its
 *            last stock snapshot row (sales carry no codes) → stock turn
 *
 * Run: node tools/merch-norms/pull.mjs [YYYY-MM-DD]      (default: latest snapshot)
 *      → ./data/masters.json, stock-raw.json, sales-raw.json (gitignored)
 * Also used by erp-dev.mjs (pullFresh, pullRemote) for the laptop's ERP page. ssh runs compressed (-C).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'data');
const SSH_HOST = process.env.MERCH_SSH_HOST || 'sunaar-vps';
const BACKEND = '/opt/sunaar-erp/backend';
const MARK = '@@MERCH-PULL@@';
const SOURCE = fs.readFileSync(path.resolve(HERE, '..', '..', 'backend', 'src', 'services', 'merchNorms', 'source.js'), 'utf8');

/** Runs `body` on the server after source.js, with `getPool` (MSSQL) and `pool` (PostgreSQL) in
    scope; `body` ends by calling done(value). Resolves with that value. */
function runRemote(body) {
    const remote = `
import 'dotenv/config';
${SOURCE}
const { getPool } = await import('${BACKEND}/src/config/mssql.js');
const { pool } = await import('${BACKEND}/src/config/db.js');
const done = (value) => process.stdout.write('\\n${MARK}' + JSON.stringify(value) + '\\n', () => process.exit(0));
${body}
`;
    return new Promise((resolve, reject) => {
        const child = spawn('ssh', ['-C', '-o', 'ConnectTimeout=20', '-o', 'BatchMode=yes', SSH_HOST, `cd ${BACKEND} && node --input-type=module -`],
            { stdio: ['pipe', 'pipe', 'pipe'] });
        const out = [], err = [];
        child.stdout.on('data', (b) => out.push(b));
        child.stderr.on('data', (b) => err.push(b));
        child.on('error', reject);
        child.on('close', (code) => {
            const text = Buffer.concat(out).toString('utf8');
            const at = text.lastIndexOf(MARK);
            if (code !== 0 || at < 0) return reject(new Error(`Pull failed (ssh exit ${code}).\n${(Buffer.concat(err).toString('utf8') + text).slice(-2000)}`));
            resolve(JSON.parse(text.slice(at + MARK.length)));
        });
        child.stdin.end(remote);
    });
}

/** { masters, stock, sales } read on the server. withSales false skips the (slow) sales. */
export function pullRemote(date = '', { withSales = true } = {}) {
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Bad date "${date}" (want YYYY-MM-DD)`);
    return runRemote(`const masters = await readMasters(await getPool());
const { stock, sales, diamondNorms, branches } = await readStockAndSales(pool, { date: ${JSON.stringify(date)}, withSales: ${withSales ? 'true' : 'false'} });
done({ masters, stock, sales, diamondNorms, branches });`);
}

/** The latest date, fast: masters, stock, sales lines and only the new snapshot day(s) of the tag
    index after indexUpTo (null → the whole index, one month at a time). See source.js readFresh. */
export function pullFresh({ indexUpTo = null } = {}) {
    return runRemote(`const [masters, fresh] = await Promise.all([readMasters(await getPool()), readFresh(pool, { indexUpTo: ${JSON.stringify(indexUpTo)} })]);
done({ masters, ...fresh });`);
}

/** Stock overview / Stock value sums of a stock date (source.js readOverview), read on the server. */
export function pullOverview(date = '') {
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Bad date "${date}" (want YYYY-MM-DD)`);
    return runRemote(`const masters = await getPool().then(readMasters).catch(() => null);
done(await readOverview(pool, { date: ${JSON.stringify(date)}, masters }));`);
}

/** What is sold → Compare with: sales sums of a span (source.js readSalesSums), read on the server. */
export function pullSalesSums(from, to) {
    return runRemote(`done(await readSalesSums(pool, { from: ${JSON.stringify(from)}, to: ${JSON.stringify(to)} }));`);
}

/** { first, last } stock snapshot dates on the server. */
export const remoteDates = () => runRemote('done(await stockDateRange(pool));');

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const { masters, stock, sales } = await pullRemote(process.argv[2] || '');
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'masters.json'), JSON.stringify(masters, null, 1));
    fs.writeFileSync(path.join(OUT, 'stock-raw.json'), JSON.stringify(stock));
    fs.writeFileSync(path.join(OUT, 'sales-raw.json'), JSON.stringify(sales));
    const traced = sales.rows.filter((r) => r[6]).length;
    console.log(`✓ masters: ${['group', 'product', 'gender', 'mfg', 'design'].map((r) => `${r} ${masters[r].length}`).join(' · ')}`);
    console.log(`✓ stock ${stock.stockDate}: ${stock.rows.length} tags`);
    console.log(`✓ sales ${sales.from} → ${sales.to}: ${sales.rows.length} lines, ${traced} traced by tag id to a stock row`);
}
