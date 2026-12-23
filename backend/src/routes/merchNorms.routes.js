import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import express from 'express';
import { merchPayload, merchDates, startMerch, merchPhotoFile, merchOverview, merchSalesSums, getMerch } from '../services/merchNorms.service.js';
import { readSiteBase, readNormBase, readLocalSlabs, writeLocalSlabs, WORKBOOK_FILE, WORKBOOK_NAME } from '../services/merchNorms/config.js';
import { addSlab, slabLabel } from '../services/merchNorms/localSlabs.js';

/* /api/stock/merch — data for the merch norms page (web/public/merch, opened from /stock/merch).
   The page is the merch site's own build; it reads these in place of its stock API and its
   static data files. web/public/merch holds only code and photos: every figure comes from here,
   so the page shows nothing without an ERP sign-in.
   Read only: every write the site could try (uploads, admin) is refused.
   The page shows all eight showrooms side by side, so it is for the roles that buy for
   every showroom, not the branch-scoped ones. Mounted before /api/stock. */
const router = Router();
/* Load the kept model now (a page open never waits for the database); the first background
   read runs a minute after the API starts. */
if (process.env.NODE_ENV !== 'test') startMerch({ delayMs: 60_000 });
router.use(requireAuth);
router.use(requireRole('super_admin', 'admin', 'inventory'));

const fail = (res, error) => {
    if (!error.status || error.status >= 500) console.error('merch norms:', error);
    res.status(error.status || 500).json({ error: { code: 'MERCH_NORMS', message: error.status && error.status < 500 ? error.message : 'Could not load merch norms.' } });
};
const date = (req) => (typeof req.query.date === 'string' ? req.query.date : '');
/* A ready-made answer: gzip already done once per model (compression() leaves it alone). */
const sendPayload = (name) => async (req, res) => {
    try {
        const p = await merchPayload(name, { date: date(req) });
        res.set('Cache-Control', 'no-store').set('Vary', 'Accept-Encoding').type('application/json');
        if (req.acceptsEncodings('gzip')) res.set('Content-Encoding', 'gzip').set('Content-Length', String(p.gz.length)).end(p.gz);
        else res.set('Content-Length', String(p.body.length)).end(p.body);
    } catch (e) { fail(res, e); }
};

/* Everything the page needs before it starts: groups + sheets per collection, and stock turn. */
router.get('/site-data', sendPayload('site-data'));
/* The merch site's own data (its data.js) and source workbook: only for signed-in users. */
router.get('/base', (_req, res) => {
    try { res.set('Cache-Control', 'no-store').type('application/json').send(readSiteBase()); } catch (e) { fail(res, e); }
});
router.get('/workbook', (_req, res) => {
    res.set('Cache-Control', 'no-store').download(WORKBOOK_FILE, WORKBOOK_NAME, (e) => { if (e && !res.headersSent) fail(res, e); });
});
router.get('/dates', async (_req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await merchDates()); } catch (e) { fail(res, e); }
});
/* The merch site's own stock API (it calls <base>/current, /history, /admin/session). */
router.get('/current', sendPayload('current'));
router.get('/history', sendPayload('history'));
router.get('/admin/session', (_req, res) => res.json({ authenticated: false }));
/* Stock photos / Sold views: every piece with its codes (stock + a year of sales), then one photo
   at a time as the cards come into view. Photos stay behind the same sign-in. */
router.get('/catalog', sendPayload('catalog'));
/* Transfer view: norm cells where one showroom has pieces above its norm and another is below it. */
router.get('/transfer', sendPayload('transfer'));
/* Stock overview / Stock value: the day's stock summed per main category × location (pieces, net g,
   diamond ct, value ₹). Only sums: one tag's value never leaves the server. */
router.get('/overview', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json({ ...await merchOverview({ date: date(req) }), normBase: readNormBase() }); } catch (e) { fail(res, e); }
});
/* What is sold → Compare with: an older span's sales summed per day × showroom × vendor × main. */
router.get('/sales-sums', async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await merchSalesSums({ from: String(req.query.from || ''), to: String(req.query.to || '') })); } catch (e) { fail(res, e); }
});
router.get('/photo/:size/:tag', async (req, res) => {
    try {
        const file = await merchPhotoFile(req.params.tag, req.params.size === 'full' ? 'full' : 'thumb');
        if (!file) return res.status(404).set('Cache-Control', 'no-store').end();
        res.set('Cache-Control', 'private, max-age=86400').type('image/webp').sendFile(file);
    } catch (e) { fail(res, e); }
});
/* Edit norms → "+ Add weight slab" / "Undo slab changes" (Gold Plain and PJWS only). The one write:
   config/local-slabs.json next to divisions.json, never the database. The model is built again on
   the next read (configStamp sees the file). */
router.post('/slabs', express.json({ limit: '4kb' }), async (req, res) => {
    try {
        const body = req.body || {};
        const id = String(body.categoryId || '');
        const m = /^(gold-plain|pjws):p\d+-g\d+$/.exec(id);
        if (!m) return res.status(400).json({ error: { code: 'SLAB', message: 'Weight slabs can be added only to Gold Plain and PJWS categories.' } });
        const model = await getMerch({});
        const cat = model.imports.find((g) => g.group.id === m[1])?.group?.categories?.find((c) => c.id === id);
        if (!cat) return res.status(404).json({ error: { code: 'SLAB', message: 'This category is not in the latest stock.' } });
        const current = cat.slabs.map((x) => [x.from, x.to]);
        const file = readLocalSlabs();
        if (body.action === 'reset') {
            if (!file[id]) return res.json({ ok: true, slabs: current });
            const base = file[id].base;
            delete file[id];
            writeLocalSlabs(file);
            console.log(`merch norms: ${cat.name} slabs back to divisions.json (${(base || []).map(slabLabel).join(', ')}) by user ${req.user?.id}`);
            return res.json({ ok: true, slabs: base || null });
        }
        let next;
        try { next = addSlab(current, body.from, body.to); } catch (e) { return res.status(400).json({ error: { code: 'SLAB', message: e.message } }); }
        file[id] = { slabs: next.slabs, base: file[id]?.base ?? current };
        writeLocalSlabs(file);
        console.log(`merch norms: ${cat.name} slabs now ${next.slabs.map(slabLabel).join(', ')} by user ${req.user?.id}`);
        return res.json({ ok: true, slabs: next.slabs, split: next.split });
    } catch (e) { fail(res, e); }
});
router.use((_req, res) => res.status(403).json({ error: { code: 'READ_ONLY', message: 'Stock here comes from JewelDB every day; uploads are off.' } }));

export default router;
