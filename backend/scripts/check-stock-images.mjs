/* Read-only probe for SP_GetStockImages on the JewelDB (MSSQL) server.
 * Credentials come from backend/.env (SQL_*). Nothing is written to any DB.
 *
 *   node scripts/check-stock-images.mjs                      first page (20 rows)
 *   node scripts/check-stock-images.mjs --pages 5            follow keyset paging for 5 pages
 *   node scripts/check-stock-images.mjs --all                walk every page until empty
 *   node scripts/check-stock-images.mjs --tag 12345          image of one tag
 *   ... --page-size 50  --save ./stock-images               (max page size 50; save writes image files)
 */
import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getPool, sql } from '../src/config/mssql.js';

const SP = 'SP_GetStockImages';
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const flag = (name) => args.includes(name);

if (flag('--help')) {
    console.log('Usage: node scripts/check-stock-images.mjs [--tag <id>] [--page-size N] [--pages N | --all] [--save <dir>]');
    process.exit(0);
}

const tagId = opt('--tag');
const pageSize = Math.min(Math.max(Number(opt('--page-size') || 20), 1), 50);
const maxPages = flag('--all') ? Infinity : Math.max(Number(opt('--pages') || 1), 1);
const saveDir = opt('--save');

/* IMAGE may arrive as varbinary (Buffer), a base64 / data-URI string, or a URL/path. */
const decodeImage = (v) => {
    if (v == null) return { kind: 'null' };
    if (Buffer.isBuffer(v)) return { kind: 'binary', bytes: v };
    const s = String(v).trim();
    if (/^https?:\/\//i.test(s) || /^[a-z]:\\|^\\\\|^\//i.test(s)) return { kind: 'path/url', text: s };
    const b64 = s.replace(/^data:[^;]+;base64,/, '');
    if (/^[A-Za-z0-9+/=\r\n]+$/.test(b64) && b64.length > 32) return { kind: 'base64', bytes: Buffer.from(b64, 'base64') };
    return { kind: 'text', text: s };
};

const sniffExt = (b) => {
    if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
    if (b[0] === 0x89 && b[1] === 0x50) return 'png';
    if (b.slice(0, 3).toString() === 'GIF') return 'gif';
    if (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') return 'webp';
    if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
    return 'bin';
};

const describe = async (row) => {
    const img = decodeImage(row.IMAGE);
    let info = img.kind;
    if (img.bytes) {
        const ext = sniffExt(img.bytes);
        info += ` ${ext} ${(img.bytes.length / 1024).toFixed(1)} KB`;
        if (saveDir) {
            const file = path.join(saveDir, `${row.BOID}_${row.TagId}.${ext}`);
            await writeFile(file, img.bytes);
            info += ` -> ${file}`;
        }
    } else if (img.text) {
        info += ` ${img.text.slice(0, 120)}`;
    }
    return { Location: row.Location ?? '', TagId: row.TagId, BOID: row.BOID, IMAGE: info };
};

const run = async (inputs) => {
    const pool = await getPool();
    const req = pool.request();
    for (const [k, [type, v]] of Object.entries(inputs)) req.input(k, type, v);
    const r = await req.execute(SP);
    return r.recordset || [];
};

try {
    if (saveDir) await mkdir(saveDir, { recursive: true });

    if (tagId) {
        const rows = await run({ TagId: /^\d+$/.test(tagId) ? [sql.BigInt, Number(tagId)] : [sql.NVarChar(100), tagId] });
        console.log(`${SP} @TagId=${tagId}: ${rows.length} row(s)`);
        if (rows[0]) console.log('Columns:', Object.keys(rows[0]).join(', '));
        console.table(await Promise.all(rows.map(describe)));
    } else {
        let last = null, page = 0, total = 0;
        while (page < maxPages) {
            const inputs = { PageSize: [sql.Int, pageSize] };
            if (last) {
                inputs.LastBoid = [sql.BigInt, Number(last.BOID)];
                inputs.LastTagId = [sql.NVarChar(50), String(last.TagId)];   // TagId comes back as text
            }
            const rows = await run(inputs);
            page += 1;
            if (!rows.length) { console.log(`Page ${page}: empty — no more pages.`); break; }
            if (page === 1) console.log('Columns:', Object.keys(rows[0]).join(', '));
            total += rows.length;
            console.log(`\nPage ${page}: ${rows.length} row(s)` + (last ? `  (after BOID=${last.BOID}, TagId=${last.TagId})` : ''));
            console.table(await Promise.all(rows.map(describe)));
            last = rows[rows.length - 1];
            if (rows.length < pageSize) { console.log('Last page reached.'); break; }
        }
        console.log(`\nTotal rows read: ${total}`);
    }
    process.exit(0);
} catch (err) {
    console.error(`✗ ${SP} failed:`, err.message);
    process.exit(1);
}
