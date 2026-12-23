/* The ERP web app on this laptop, with the Merch Norms page on live data.  READ ONLY.
 *
 * The laptop has no database login (the server's .env stays on the server), so:
 *   http://localhost:5175        the ERP's own web app (Vite, web/), as in development
 *   /api/stock/merch/*           answered here, like backend/src/routes/merchNorms.routes.js:
 *                                the reads run on the server over ssh (pull.mjs → the backend's
 *                                merchNorms/source.js, READ ONLY); the model is kept ready by the
 *                                backend's own merchNorms/engine.js (files in ./data/cache, so a restart
 *                                opens at once). The sign-in is checked with the live /api/auth/me.
 *                                Piece photos (/photo/:size/:tag) come from the server over one ssh
 *                                session (photo-pull.mjs) and are kept in ./data/cache/photos.
 *   POST /api/stock/merch/slabs  the one write: a weight slab added in Edit norms (or "Undo slab changes")
 *                                goes into backend/src/services/merchNorms/config/local-slabs.json on THIS
 *                                laptop; the model is built again from it. Nothing goes to the server or the DB.
 *   every other /api, /uploads   passed to the live ERP API, but only to read: GET/HEAD/OPTIONS, plus
 *                                sign-in and sign-out. Anything else (save, edit, delete, upload…)
 *                                is refused here, so nothing on the live ERP changes from the laptop.
 *
 * Run: node tools/merch-norms/erp-dev.mjs   (.claude/launch.json "erp-merch")
 *      then sign in at http://localhost:5175 with your ERP account and open Stock → Merch Norms.
 */
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { pullFresh, pullRemote, remoteDates, pullOverview, pullSalesSums } from './pull.mjs';
import { createOverviewCache, createSalesSumsCache } from '../../backend/src/services/merchNorms/overview.js';
import { createMerchEngine } from '../../backend/src/services/merchNorms/engine.js';
import { createPhotoStore } from '../../backend/src/services/merchNorms/photos.js';
import { fetchPhoto } from './photo-pull.mjs';
import { readSiteBase, readNormBase, WORKBOOK_FILE, WORKBOOK_NAME, readLocalSlabs, writeLocalSlabs } from '../../backend/src/services/merchNorms/config.js';
import { addSlab, slabLabel } from '../../backend/src/services/merchNorms/localSlabs.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..', '..', 'web');
const LIVE = new URL(process.env.ERP_LIVE_API || 'https://erp.anvatrix.cloud');
const BRIDGE_PORT = Number(process.env.MERCH_BRIDGE_PORT || 5191);
const WEB_PORT = Number(process.env.ERP_WEB_PORT || 5175);
const ROLES = new Set(['super_admin', 'admin', 'inventory']);           // = merchNorms.routes.js
const AUTH_WRITES = new Set(['/api/auth/login', '/api/auth/logout', '/api/auth/forgot-password', '/api/auth/verify-otp', '/api/auth/reset-password']);

const sendJson = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
};

/* ── sign-in check against the live API ─────────────────────────────── */
const sessions = new Map();   // token → { at, user }
const liveJson = (pathname, headers) => new Promise((resolve, reject) => {
    const req = https.request(new URL(pathname, LIVE), { method: 'GET', headers }, (r) => {
        const chunks = [];
        r.on('data', (b) => chunks.push(b));
        r.on('end', () => { try { resolve({ status: r.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }); } catch (e) { reject(e); } });
    });
    req.setTimeout(15000, () => req.destroy(new Error('live /api/auth/me did not answer in 15 s')));
    req.on('error', reject);
    req.end();
});
async function userOf(req) {
    const auth = String(req.headers.authorization || '');
    if (!auth.startsWith('Bearer ')) return null;
    const hit = sessions.get(auth);
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.user;
    const { status, body } = await liveJson('/api/auth/me', { Authorization: auth });
    const user = status === 200 ? body.user : null;
    if (user) sessions.set(auth, { at: Date.now(), user }); else sessions.delete(auth);
    return user;
}

/* ── merch data: server reads over ssh, the backend's engine ────────── */
const engine = createMerchEngine({
    dir: path.join(HERE, 'data', 'cache'),
    io: { fresh: pullFresh, old: (date) => pullRemote(date), dates: remoteDates },
    log: (m) => console.log('  ' + m),
});
const photos = createPhotoStore({ dir: path.join(HERE, 'data', 'cache', 'photos'), fetchPhoto, log: (m) => console.log('  ' + m) });
const sendPhoto = async (res, size, tag) => {
    const file = await photos.photoFile(decodeURIComponent(tag), size === 'full' ? 'full' : 'thumb');
    if (!file) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=86400' });
    fs.createReadStream(file).pipe(res);
};
const overview = createOverviewCache({ read: (date) => pullOverview(date) });
const salesSums = createSalesSumsCache({ read: (from, to) => pullSalesSums(from, to) });
const PAD = Buffer.alloc(256 * 1024, 0x20);
const sendPayload = async (req, res, name, date) => {
    const p = await engine.payload(name, { date });
    /* Laptop only: sent plain, not gzip. Through the Vite proxy a gzip body's last piece sometimes never
       comes (the browser holds it back until the stream ends); a plain body with Content-Length lets the
       page see it is complete (gallery.js get). Local, so the size does not matter. */
    const gz = false && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
    /* The proxy also holds back the last few tens of KB of a big body: so 256 KB of spaces follow the JSON
       (allowed after JSON). What is held back is only spaces, and the page finds the JSON whole. */
    const body = gz ? p.gz : Buffer.concat([p.body, PAD]);
    /* X-Json-Bytes: where the JSON ends, so the page stops reading there and does not wait for the held-back tail. */
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding',
        ...(gz ? { 'Content-Encoding': 'gzip' } : { 'X-Json-Bytes': p.body.length }), 'Content-Length': body.length });
    res.end(body);
};

/* ── weight slabs added in Edit norms: a file on this laptop only (localSlabs.js) ── */
const readBody = (req, limit = 4096) => new Promise((resolve, reject) => {
    const parts = []; let n = 0;
    req.on('data', (b) => { n += b.length; if (n > limit) { reject(Object.assign(new Error('Request too large.'), { status: 413 })); req.destroy(); } else parts.push(b); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch { reject(Object.assign(new Error('Send JSON.'), { status: 400 })); } });
    req.on('error', reject);
});
async function saveSlab(req, res) {
    const body = await readBody(req);
    const id = String(body.categoryId || '');
    const m = /^(gold-plain|pjws):p\d+-g\d+$/.exec(id);
    if (!m) return sendJson(res, 400, { error: { code: 'SLAB', message: 'Weight slabs can be added only to Gold Plain and PJWS categories.' } });
    const model = await engine.getMerch({});
    const cat = model.imports.find((g) => g.group.id === m[1])?.group?.categories?.find((c) => c.id === id);
    if (!cat) return sendJson(res, 404, { error: { code: 'SLAB', message: 'This category is not in the latest stock.' } });
    const current = cat.slabs.map((s) => [s.from, s.to]);
    const file = readLocalSlabs();
    if (body.action === 'reset') {
        if (!file[id]) return sendJson(res, 200, { ok: true, slabs: current });
        const base = file[id].base;
        delete file[id];
        writeLocalSlabs(file);
        console.log(`  merch norms: ${cat.name} slabs back to divisions.json (${(base || []).map(slabLabel).join(', ')})`);
        return sendJson(res, 200, { ok: true, slabs: base || null });
    }
    let next;
    try { next = addSlab(current, body.from, body.to); } catch (e) { return sendJson(res, 400, { error: { code: 'SLAB', message: e.message } }); }
    file[id] = { slabs: next.slabs, base: file[id]?.base ?? current };
    writeLocalSlabs(file);
    console.log(`  merch norms: ${cat.name} slabs now ${next.slabs.map(slabLabel).join(', ')}`);
    return sendJson(res, 200, { ok: true, slabs: next.slabs, split: next.split });
}

async function merchApi(req, res, url) {
    const user = await userOf(req);
    if (!user) return sendJson(res, 401, { message: 'Please sign in again.' });
    if (!ROLES.has(user.role)) return sendJson(res, 403, { message: 'Merch norms are for super admin, admin and inventory.' });
    const route = url.pathname.slice('/api/stock/merch'.length);
    const date = url.searchParams.get('date') || '';
    try {
        if (route === '/slabs' && req.method === 'POST') return await saveSlab(req, res);
        if (req.method !== 'GET') return sendJson(res, 403, { error: { code: 'READ_ONLY', message: 'Stock here comes from JewelDB every day; uploads are off.' } });
        if (route === '/dates') return sendJson(res, 200, await engine.getDates());
        if (route === '/base') { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(readSiteBase()); }
        if (route === '/workbook') {
            res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Cache-Control': 'no-store',
                'Content-Disposition': `attachment; filename="${WORKBOOK_NAME}"` });
            return fs.createReadStream(WORKBOOK_FILE).pipe(res);
        }
        if (route === '/admin/session') return sendJson(res, 200, { authenticated: false });
        if (route === '/overview') return sendJson(res, 200, { ...await overview({ date }), normBase: readNormBase() });
        if (route === '/sales-sums') {   // with Content-Length and the space padding, as sendPayload (Vite proxy tail)
            const json = Buffer.from(JSON.stringify(await salesSums({ from: url.searchParams.get('from') || '', to: url.searchParams.get('to') || '' })));
            const body = Buffer.concat([json, PAD]);
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': body.length, 'X-Json-Bytes': json.length });
            return res.end(body);
        }
        if (route === '/site-data' || route === '/current' || route === '/history' || route === '/catalog' || route === '/transfer') return await sendPayload(req, res, route.slice(1), date);
        const photo = /^\/photo\/(thumb|full)\/([^/]+)$/.exec(route);
        if (photo) return await sendPhoto(res, photo[1], photo[2]);
        return sendJson(res, 403, { error: { code: 'READ_ONLY', message: 'Stock here comes from JewelDB every day; uploads are off.' } });
    } catch (e) {
        if (!e.status) console.error('merch norms:', e.message);
        return sendJson(res, e.status || 500, { error: { code: 'MERCH_NORMS', message: e.status ? e.message : 'Could not load merch norms.' } });
    }
}

/* ── everything else: the live API, read only ───────────────────────── */
function passToLive(req, res, url) {
    const read = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (!read && !AUTH_WRITES.has(url.pathname)) {
        req.resume();
        console.log(`  blocked ${req.method} ${url.pathname} (laptop preview is read only)`);
        return sendJson(res, 403, { message: 'Laptop preview is read only: this change was not sent to the live ERP.' });
    }
    const headers = { ...req.headers, host: LIVE.host };
    delete headers.origin; delete headers.referer;
    const up = https.request(new URL(url.pathname + url.search, LIVE), { method: req.method, headers }, (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
    });
    up.on('error', (e) => { if (!res.headersSent) sendJson(res, 502, { message: `Live API not reachable: ${e.message}` }); else res.end(); });
    req.pipe(up);
}

http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/stock/merch' || url.pathname.startsWith('/api/stock/merch/')) {
        const t0 = Date.now();
        res.on('finish', () => console.log(`  ${req.method} ${url.pathname}${url.search} → ${res.statusCode} in ${Date.now() - t0} ms`));
        res.on('close', () => { if (!res.writableFinished) console.log(`  ${req.method} ${url.pathname} closed by the browser after ${Date.now() - t0} ms`); });
        merchApi(req, res, url).catch((e) => sendJson(res, 500, { message: e.message }));
        return;
    }
    passToLive(req, res, url);
}).listen(BRIDGE_PORT, '127.0.0.1', () => {
    console.log(`Merch bridge → http://127.0.0.1:${BRIDGE_PORT} (live API ${LIVE.origin}, read only)`);
    /* The ERP web app, with its /api proxy pointed here. */
    const vite = spawn(process.execPath, [path.join(WEB, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', String(WEB_PORT), '--strictPort'],
        { cwd: WEB, stdio: 'inherit', env: { ...process.env, VITE_PROXY_TARGET: `http://127.0.0.1:${BRIDGE_PORT}` } });
    const stop = () => { vite.kill(); process.exit(0); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    vite.on('exit', (code) => { console.log(`vite exited (${code})`); process.exit(code ?? 0); });
    /* The kept model opens at once; a fresh read (new snapshot day, sales) runs in the background. */
    engine.start({ delayMs: 0 });
});
