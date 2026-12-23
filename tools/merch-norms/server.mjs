/* Sunaar — Merch norms (LOCAL).
 *
 * Serves the merch.sunaarthejeweller.tech build from ./site-original exactly as
 * it is, with two local swaps:
 *   /gold-plain-data.js          → ./data/gold-plain-data.js (Gold Plain + PJWS, by master code)
 *   /api/local-stock/current     → ./data/stock-current.json (the pulled day's mapped stock)
 *   /api/local-stock/history     → ./data/stock-history.json
 *   /local-fixes.css             → ./local-fixes.css, linked into index.html as it is served
 *                                  (layout fixes only; ./site-original stays untouched)
 *   /index-*.js                  → the site's bundle + local-patch.mjs (showroom-wise split
 *                                  for the selected weight slabs), patched as it is served
 * Uploads and admin sign-in are switched off. Norm edits stay in this browser's
 * local storage (the site's own Edit norms); use Export CSV to take them out.
 *
 * No database, no network, no dependencies. Build the data first:
 *   node tools/merch-norms/build-data.mjs
 *   node tools/merch-norms/server.mjs        → http://localhost:5190
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { patchBundle, patchComparison } from './local-patch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(HERE, 'site-original');
const DATA = path.join(HERE, 'data');
const PORT = Number(process.env.MERCH_PORT || 5190);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.webp': 'image/webp', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
const OVERRIDES = { '/gold-plain-data.js': path.join(DATA, 'gold-plain-data.js'), '/local-fixes.css': path.join(HERE, 'local-fixes.css') };
const FIXES_LINK = '<link rel="stylesheet" href="/local-fixes.css">';

const send = (res, status, body, type = TYPES['.json']) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
};
const sendJson = (res, status, value) => send(res, status, JSON.stringify(value));
const sendFile = (res, file) => fs.readFile(file, (err, buf) => (err
    ? sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } })
    : send(res, 200, buf, TYPES[path.extname(file)] || 'application/octet-stream')));

const API = '/api/local-stock';
const disabled = { error: { code: 'LOCAL_READ_ONLY', message: 'This local copy is read-only: stock comes from the local bangle mapping.' } };

http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = decodeURIComponent(url.pathname);
    if (p.startsWith(API)) {
        const route = p.slice(API.length);
        if (req.method === 'GET' && route === '/current') return sendFile(res, path.join(DATA, 'stock-current.json'));
        if (req.method === 'GET' && route === '/history') return sendFile(res, path.join(DATA, 'stock-history.json'));
        if (req.method === 'GET' && route === '/admin/session') return sendJson(res, 200, { authenticated: false });
        req.resume();
        return sendJson(res, 403, disabled);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, disabled);
    if (OVERRIDES[p]) return sendFile(res, OVERRIDES[p]);
    const file = path.join(SITE, p === '/' ? 'index.html' : p);
    if (!file.startsWith(SITE + path.sep)) return sendJson(res, 403, disabled);
    const target = fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(SITE, 'index.html');
    /* The site's bundle: add the local showroom-wise slab split (local-patch.mjs). */
    if (/^index-[\w-]+\.js$/.test(path.basename(target))) {
        return fs.readFile(target, 'utf8', (err, js) => {
            if (err) return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
            try { return send(res, 200, patchBundle(js), TYPES['.js']); }
            catch (e) { console.error(e.message); return send(res, 200, js, TYPES['.js']); }
        });
    }
    /* The site's comparison layer: each showroom reads its own norms (local-patch.mjs). */
    if (path.basename(target) === 'comparison.js') {
        return fs.readFile(target, 'utf8', (err, js) => (err
            ? sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } })
            : send(res, 200, patchComparison(js), TYPES['.js'])));
    }
    if (path.basename(target) !== 'index.html') return sendFile(res, target);
    /* The page itself: add the local stylesheet after the site's own, so it wins. */
    return fs.readFile(target, 'utf8', (err, html) => (err
        ? sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } })
        : send(res, 200, html.replace('</head>', `  ${FIXES_LINK}\n  </head>`), TYPES['.html'])));
}).listen(PORT, '127.0.0.1', () => {
    console.log(`Merch norms (local) → http://localhost:${PORT}`);
});
