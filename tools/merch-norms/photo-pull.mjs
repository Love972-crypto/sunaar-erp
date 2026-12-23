/* Piece photos for the laptop's ERP page (erp-dev.mjs).  READ ONLY.
 *
 * The laptop has no database login, so one ssh session to the server stays open while photos are
 * asked for: the server's node runs SP_GetStockImages with the server's own MSSQL connection and
 * converts the picture there (backend/src/services/merchNorms/photos.js, the same code the API
 * uses); only the two small WebP files come back. The session closes after 2 min without asks and
 * opens again on the next one. The session's stdin first carries the script (its exact length, read
 * by `head -c`), then the asks, one "id<TAB>tag" line each, which the script reads on fd 3 (a copy of
 * that stdin). Asks are sent only after the script says it is ready, so `head` never takes one.
 *
 * fetchPhoto(tag) → { thumb, full } | null, for createPhotoStore (photos.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SSH_HOST = process.env.MERCH_SSH_HOST || 'sunaar-vps';
const BACKEND = '/opt/sunaar-erp/backend';
const MARK = '@@MERCH-PHOTO@@';
const IDLE_MS = 2 * 60e3;
/* photos.js without its imports/exports, run on the server (its node_modules has sharp). */
const PHOTOS = fs.readFileSync(path.resolve(HERE, '..', '..', 'backend', 'src', 'services', 'merchNorms', 'photos.js'), 'utf8')
    .replace(/^import .*$/gm, '').replace(/^export /gm, '');

const REMOTE = `
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import readline from 'node:readline';
${PHOTOS}
const { getPool, sql } = await import('${BACKEND}/src/config/mssql.js');
const pool = await getPool();
const out = (o) => process.stdout.write('${MARK}' + JSON.stringify(o) + '\\n');
const one = async (id, tag) => {
    try {
        const r = await pool.request().input('TagId', sql.NVarChar(50), tag).execute('SP_GetStockImages');
        for (const row of r.recordset || []) {
            const buf = photoBytes(row.IMAGE);
            if (!buf) continue;
            try { const p = await convertPhoto(buf); return out({ id, thumb: p.thumb.toString('base64'), full: p.full.toString('base64') }); } catch { /* next */ }
        }
        out({ id, none: true });
    } catch (e) { out({ id, error: e.message }); }
};
out({ ready: true });
readline.createInterface({ input: fs.createReadStream(null, { fd: 3 }) }).on('line', (line) => {
    const [id, tag] = line.split('\\t');
    if (id && tag) one(id, tag);
}).on('close', () => process.exit(0));
`;

let child = null, ready = null, idle = 0, seq = 0;
const waiting = new Map();   // id → { resolve, reject }

function open() {
    if (child) return ready;
    const script = Buffer.from(REMOTE, 'utf8');
    child = spawn('ssh', ['-C', '-o', 'ConnectTimeout=20', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', SSH_HOST,
        `cd ${BACKEND} && exec 3<&0 && head -c ${script.length} | node --input-type=module -`], { stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.write(script);
    const me = child;
    let buf = '', err = '';
    ready = new Promise((resolve, reject) => {
        me.stdout.on('data', (b) => {
            buf += b.toString('utf8');
            let nl;
            while ((nl = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
                const at = line.indexOf(MARK);
                if (at < 0) continue;
                const o = JSON.parse(line.slice(at + MARK.length));
                if (o.ready) { resolve(); continue; }
                const w = waiting.get(o.id);
                if (!w) continue;
                waiting.delete(o.id);
                if (o.error) w.reject(new Error(o.error));
                else w.resolve(o.none ? null : { thumb: Buffer.from(o.thumb, 'base64'), full: Buffer.from(o.full, 'base64') });
            }
        });
        me.stderr.on('data', (b) => { err = (err + b.toString('utf8')).slice(-2000); });
        me.on('error', reject);
        me.on('close', (code) => {
            if (child === me) child = null;
            const e = new Error(`photo session closed (ssh exit ${code}) ${err.trim().slice(-300)}`);
            reject(e);
            for (const [id, w] of waiting) { waiting.delete(id); w.reject(e); }
        });
    });
    ready.catch(() => {});
    return ready;
}

/** One tag's photo from the server: { thumb, full } WebP buffers, or null when it has none. */
export async function fetchPhoto(tag) {
    await open();
    clearTimeout(idle);
    const id = String(++seq);
    const p = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
    child.stdin.write(`${id}\t${String(tag).replace(/[\t\r\n]/g, ' ')}\n`);
    try { return await p; } finally {
        if (!waiting.size) { clearTimeout(idle); idle = setTimeout(() => { if (!waiting.size) child?.stdin.end(); }, IDLE_MS); idle.unref?.(); }
    }
}
