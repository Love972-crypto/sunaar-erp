/* Vendor product photo access (W2-05, SEC-14).
 *
 * Drives the real routers over loopback HTTP with the application pool
 * stubbed, so no database is needed:
 *   - /api/photos/:id answers 404 without a valid signed link (owner decision
 *     OQ-17, U244: approved photos require sign-in too); with one it serves
 *     approved / ordered products only, private and no-store.
 *   - /api/vendors/products/photos/:id (staff) and
 *     /api/vendor/products/photos/:id (own vendor) require sign-in, apply
 *     the role status whitelist / ownership and send private, no-store.
 *   - Both private routes also accept the short-lived signed links API
 *     responses hand out (?exp=…&sig=…), so a plain <img src> loads them —
 *     for that scope and photo only, until they expire.
 *   - The legacy static /api/uploads and /uploads mounts read the vendor and
 *     product from the path, need a valid signed link for that file's photo
 *     row, and apply the same approved / ordered rule.
 * The SQL predicates themselves run against PostgreSQL in
 * vendorProductIntegrity.test.js when its database is provided.
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { pool } from '../src/config/db.js';
import { signToken } from '../src/utils/jwt.js';
import { apiErrorHandler } from '../src/utils/httpError.js';
import photoRoutes, {
    createLegacyUploadsRouter,
    resolveLegacyUploadProduct,
} from '../src/routes/photo.routes.js';
import { vendorSelfRouter, vendorProductReviewRouter } from '../src/routes/vendorProduct.routes.js';
import {
    PHOTO_URL_MIN_LIFETIME_SECONDS,
    signPrivatePhotoQuery,
    verifyPrivatePhotoSignature,
} from '../src/services/vendorProduct.service.js';

/* Signed photo links need a secret of at least 32 characters (server.js's
   boot rule); the loopback test contract may supply a shorter throwaway one. */
if (String(process.env.JWT_SECRET || '').length < 32) process.env.JWT_SECRET = 'local-test-only-secret-for-photo-links';

const PRODUCTS = new Map([
    [11, { vendor_id: 7, status: 'draft' }],
    [12, { vendor_id: 7, status: 'approved' }],
    [13, { vendor_id: 8, status: 'submitted' }],
    [14, { vendor_id: 8, status: 'ordered' }],
    [15, { vendor_id: 7, status: 'rejected' }],
    [16, { vendor_id: 8, status: 'cancelled' }],
]);
/* Legacy on-disk photos: file_path → photo row (U244: a signed link names the row's id). */
const LEGACY_PHOTOS = new Map([
    ['vendor-products/7/11/img-1.webp', { id: 201, product_id: 11 }],
    ['vendor-products/7/12/img-1.webp', { id: 202, product_id: 12 }],
    ['vendor-products/8/13/img-1.webp', { id: 203, product_id: 13 }],
    ['vendor-products/8/14/img-1.webp', { id: 204, product_id: 14 }],
    ['vendor-products/7/12/img-9.webp', { id: 209, product_id: 12 }],   // approved, missing on disk
]);
const PHOTOS = new Map([
    [101, { product_id: 11, bytes: 'DRAFT-OF-VENDOR-7' }],
    [102, { product_id: 12, bytes: 'APPROVED-OF-VENDOR-7' }],
    [103, { product_id: 13, bytes: 'SUBMITTED-OF-VENDOR-8' }],
    [104, { product_id: 14, bytes: 'ORDERED-OF-VENDOR-8' }],
    [105, { product_id: 15, bytes: 'REJECTED-OF-VENDOR-7' }],
    [106, { product_id: 16, bytes: 'CANCELLED-OF-VENDOR-8' }],
]);

const staff = (id, accountType, role) => ({
    id, account_type: accountType, role, is_active: true, session_version: 0,
    branch_ids: accountType === 'employee' ? [4] : null, emp_code: accountType === 'employee' ? `E${id}` : null,
});
const ACCOUNTS = {
    admin:          staff(1, 'admin', 'admin'),
    super_admin:    staff(2, 'admin', 'super_admin'),
    inventory:      staff(21, 'employee', 'inventory'),
    manager:        staff(22, 'employee', 'manager'),
    branch_manager: staff(23, 'employee', 'branch_manager'),
    floor_manager:  staff(24, 'employee', 'floor_manager'),
    user:           staff(25, 'employee', 'user'),
    vendor7: { id: 7, account_type: 'vendor', role: 'vendor', is_active: true, session_version: 0,
        branch_ids: null, emp_code: null, main_categories: ['gold-plain'] },
    vendor8: { id: 8, account_type: 'vendor', role: 'vendor', is_active: true, session_version: 0,
        branch_ids: null, emp_code: null, main_categories: ['gold-plain'] },
};
const tokenFor = (account) => signToken({
    sub: account.id, account_type: account.account_type, role: account.role,
    branch_ids: account.branch_ids, emp_code: account.emp_code,
    ...(account.account_type === 'vendor' ? { main_categories: account.main_categories } : {}),
});

const queries = [];
const findAccount = (type, id) => Object.values(ACCOUNTS)
    .find((account) => account.account_type === type && account.id === Number(id));
const result = (rows) => ({ rows, rowCount: rows.length });

const stubQuery = async (sql, params = []) => {
    queries.push({ sql, params });
    if (/FROM admins\b/.test(sql)) return result([findAccount('admin', params[0])].filter(Boolean));
    if (/FROM employees em\b/.test(sql)) return result([findAccount('employee', params[0])].filter(Boolean));
    if (/FROM vendors\.accounts v\s+WHERE v\.id = \$1/.test(sql)) return result([findAccount('vendor', params[0])].filter(Boolean));

    if (/WHERE pp\.file_path = \$1 AND p\.id = \$2 AND p\.vendor_id = \$3 AND p\.status = ANY\(\$4::text\[\]\)/.test(sql)) {
        const [rel, productId, vendorId, statuses] = params;
        const photo = LEGACY_PHOTOS.get(rel);
        const product = photo && photo.product_id === productId && PRODUCTS.get(productId);
        return result(product && product.vendor_id === vendorId && statuses.includes(product.status) ? [{ id: photo.id }] : []);
    }
    if (/FROM vendors\.product_photos pp\s+JOIN vendors\.products p ON p\.id = pp\.product_id/.test(sql)) {
        /* The predicates must be in SQL; the stub then applies them the way
           PostgreSQL would for these parameters. */
        assert.match(sql, /\(\$2::text\[\] IS NULL OR p\.status = ANY\(\$2::text\[\]\)\)/);
        assert.match(sql, /\(\$3::int IS NULL OR p\.vendor_id = \$3::int\)/);
        const [photoId, statuses, vendorId] = params;
        const photo = PHOTOS.get(photoId);
        const product = photo && PRODUCTS.get(photo.product_id);
        if (!product) return result([]);
        if (statuses !== null && !statuses.includes(product.status)) return result([]);
        if (vendorId !== null && product.vendor_id !== vendorId) return result([]);
        return result([{ id: photoId, file_data: Buffer.from(photo.bytes), mime_type: 'image/webp',
            file_path: `db/${product.vendor_id}/${photo.product_id}/img-a.webp` }]);
    }
    if (/FROM vendors\.products\s+WHERE id = \$1 AND vendor_id = \$2 AND status = ANY\(\$3::text\[\]\)/.test(sql)) {
        const [productId, vendorId, statuses] = params;
        const product = PRODUCTS.get(productId);
        return result(product && product.vendor_id === vendorId && statuses.includes(product.status) ? [{ '?column?': 1 }] : []);
    }
    throw new Error(`Unexpected query in photo access fixture: ${sql.slice(0, 80)}`);
};

const uploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sunaar-photo-access-'));
const writeUpload = (rel, text) => {
    const abs = path.join(uploadRoot, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
};
writeUpload('vendor-products/7/11/img-1.webp', 'LEGACY-DRAFT');
writeUpload('vendor-products/7/12/img-1.webp', 'LEGACY-APPROVED');
writeUpload('vendor-products/8/14/img-1.webp', 'LEGACY-ORDERED');
writeUpload('vendor-products/8/13/img-1.webp', 'LEGACY-SUBMITTED');
writeUpload('other/private-note.txt', 'NOT A CATALOG PHOTO');

let server;
let base;
const originalQuery = pool.query;

before(async () => {
    pool.query = stubQuery;
    const app = express();
    /* Same mount order and shape as server.js. */
    const legacyUploads = createLegacyUploadsRouter({ uploadRoot });
    app.use('/api/uploads', legacyUploads);
    app.use('/api/photos', photoRoutes);
    app.use('/api/vendors/products', vendorProductReviewRouter);
    app.use('/api/vendor/products', vendorSelfRouter);
    app.use('/uploads', legacyUploads);
    app.use('/fallback', createLegacyUploadsRouter({ uploadRoot, fallbackUrl: 'http://upload-fallback.invalid/' }));
    app.use((_req, res) => res.status(404).json({ message: 'Route not found.' }));
    app.use(apiErrorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    pool.query = originalQuery;
    if (server) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
    fs.rmSync(uploadRoot, { recursive: true, force: true });
});

const get = async (urlPath, { as, method = 'GET', redirect = 'follow' } = {}) => {
    const response = await fetch(`${base}${urlPath}`, {
        method,
        redirect,
        headers: as ? { Authorization: `Bearer ${tokenFor(as)}` } : {},
    });
    const body = Buffer.from(await response.arrayBuffer()).toString('utf8');
    return { status: response.status, body, headers: response.headers };
};

const linkFor = (photoId, scope = 'staff') => signPrivatePhotoQuery(photoId, { scope });

test('/api/photos needs a valid signed link, approved photos included (OQ-17); with one it serves approved and ordered only', async () => {
    const unsignedBefore = queries.length;
    for (const id of [101, 102, 103, 104, 105, 106]) {
        const reply = await get(`/api/photos/${id}`);
        assert.equal(reply.status, 404, `unsigned photo ${id} of a ${PRODUCTS.get(PHOTOS.get(id).product_id).status} product`);
        assert.equal(reply.body, '');
        assert.equal(reply.headers.get('cache-control'), 'private, no-store');
    }
    assert.equal(queries.length, unsignedBefore, 'no signed link: answered before any database read');

    for (const id of [101, 103, 105, 106]) {
        const reply = await get(`/api/photos/${id}${linkFor(id)}`);
        assert.equal(reply.status, 404, `a signed link never widens photo ${id} beyond approved / ordered`);
        assert.equal(reply.headers.get('cache-control'), 'private, no-store');
    }
    const approved = await get(`/api/photos/102${linkFor(102)}`);
    assert.equal(approved.status, 200);
    assert.equal(approved.body, 'APPROVED-OF-VENDOR-7');
    assert.equal(approved.headers.get('cache-control'), 'private, no-store', 'never a public cache header');
    assert.equal(approved.headers.get('content-type'), 'image/webp');
    const ordered = await get(`/api/photos/104${linkFor(104, 'vendor')}`);
    assert.equal(ordered.status, 200, 'a vendor-scope link is verified the same way');
    assert.equal(ordered.body, 'ORDERED-OF-VENDOR-8');
    assert.equal((await get(`/api/photos/102${linkFor(104)}`)).status, 404, 'a link for another photo');

    assert.equal((await get(`/api/photos/999${linkFor(999)}`)).status, 404);
    const before = queries.length;
    for (const bad of ['abc', '0', '-1', '1e3', '007', '99999999999']) {
        assert.equal((await get(`/api/photos/${bad}`)).status, 400, bad);
    }
    assert.equal(queries.length, before, 'malformed ids never reach the database');
});

test('a signed-in token does not widen the public route', async () => {
    assert.equal((await get('/api/photos/101', { as: ACCOUNTS.admin })).status, 404);
    assert.equal((await get('/api/photos/102', { as: ACCOUNTS.admin })).status, 404, 'a bearer token is not a signed link');
});

test('staff photo route: approval roles see any status, other staff roles only approved/ordered', async () => {
    assert.equal((await get('/api/vendors/products/photos/101')).status, 401);

    for (const role of ['admin', 'super_admin', 'inventory']) {
        for (const id of [101, 103, 105, 106, 102]) {
            const reply = await get(`/api/vendors/products/photos/${id}`, { as: ACCOUNTS[role] });
            assert.equal(reply.status, 200, `${role} photo ${id}`);
            assert.equal(reply.body, PHOTOS.get(id).bytes);
            assert.equal(reply.headers.get('cache-control'), 'private, no-store');
        }
    }
    for (const role of ['manager', 'branch_manager', 'floor_manager']) {
        for (const id of [101, 103, 105, 106]) {
            const reply = await get(`/api/vendors/products/photos/${id}`, { as: ACCOUNTS[role] });
            assert.equal(reply.status, 404, `${role} must not read photo ${id}`);
            assert.equal(reply.body, '');
            assert.equal(reply.headers.get('cache-control'), 'private, no-store');
        }
        const approved = await get('/api/vendors/products/photos/102', { as: ACCOUNTS[role] });
        assert.equal(approved.status, 200, `${role} approved photo`);
        assert.equal(approved.headers.get('cache-control'), 'private, no-store');
        assert.equal((await get('/api/vendors/products/photos/104', { as: ACCOUNTS[role] })).status, 200);
    }
    assert.equal((await get('/api/vendors/products/photos/102', { as: ACCOUNTS.user })).status, 403);
    assert.equal((await get('/api/vendors/products/photos/101', { as: ACCOUNTS.vendor7 })).status, 403);
    assert.equal((await get('/api/vendors/products/photos/abc', { as: ACCOUNTS.admin })).status, 400);
});

test("vendor photo route: own products at any status; another vendor's draft is 404", async () => {
    assert.equal((await get('/api/vendor/products/photos/101')).status, 401);

    const foreignDraft = await get('/api/vendor/products/photos/101', { as: ACCOUNTS.vendor8 });
    assert.equal(foreignDraft.status, 404);
    assert.equal(foreignDraft.body, '');
    assert.equal(foreignDraft.headers.get('cache-control'), 'private, no-store');
    assert.equal((await get('/api/vendor/products/photos/102', { as: ACCOUNTS.vendor8 })).status, 404,
        "even another vendor's approved photo is not served on the vendor route");

    for (const id of [101, 102, 105]) {
        const own = await get(`/api/vendor/products/photos/${id}`, { as: ACCOUNTS.vendor7 });
        assert.equal(own.status, 200, `vendor 7 photo ${id}`);
        assert.equal(own.body, PHOTOS.get(id).bytes);
        assert.equal(own.headers.get('cache-control'), 'private, no-store');
    }
    assert.equal((await get('/api/vendor/products/photos/101', { as: ACCOUNTS.admin })).status, 403);
    assert.equal((await get('/api/vendor/products/photos/0', { as: ACCOUNTS.vendor7 })).status, 400);
});

const HOUR_MS = 60 * 60 * 1000;
const signed = (photoId, scope, now) => signPrivatePhotoQuery(photoId, { scope, ...(now === undefined ? {} : { now }) });
const linkParts = (query) => Object.fromEntries(new URLSearchParams(query.slice(1)));

test('signed photo links load without a bearer token, for their own scope and photo only', async () => {
    const staffDraft = signed(101, 'staff');
    assert.match(staffDraft, /^\?exp=\d+&sig=[A-Za-z0-9_-]{43}$/);
    const plain = await get(`/api/vendors/products/photos/101${staffDraft}`);
    assert.equal(plain.status, 200, 'a plain <img> request with a staff link');
    assert.equal(plain.body, 'DRAFT-OF-VENDOR-7');
    assert.equal(plain.headers.get('cache-control'), 'private, no-store');
    assert.equal((await get(`/api/vendors/products/photos/105${signed(105, 'staff')}`)).body, 'REJECTED-OF-VENDOR-7');

    const vendorDraft = signed(101, 'vendor');
    const own = await get(`/api/vendor/products/photos/101${vendorDraft}`);
    assert.equal(own.status, 200, 'a plain <img> request with a vendor link');
    assert.equal(own.body, 'DRAFT-OF-VENDOR-7');
    assert.equal(own.headers.get('cache-control'), 'private, no-store');

    const { exp, sig } = linkParts(staffDraft);
    const tamperedSig = `${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`;
    const denied = [
        ['another photo', `/api/vendors/products/photos/103${staffDraft}`],
        ['staff link on the vendor route', `/api/vendor/products/photos/101${staffDraft}`],
        ['vendor link on the staff route', `/api/vendors/products/photos/101${vendorDraft}`],
        ['tampered signature', `/api/vendors/products/photos/101?exp=${exp}&sig=${tamperedSig}`],
        ['moved expiry', `/api/vendors/products/photos/101?exp=${Number(exp) + 3600}&sig=${sig}`],
        ['no signature', `/api/vendors/products/photos/101?exp=${exp}`],
        ['no expiry', `/api/vendors/products/photos/101?sig=${sig}`],
        ['repeated expiry', `/api/vendors/products/photos/101${staffDraft}&exp=${exp}`],
        ['expired', `/api/vendors/products/photos/101${signed(101, 'staff', Date.now() - 6 * HOUR_MS)}`],
        ['too far ahead', `/api/vendors/products/photos/101${signed(101, 'staff', Date.now() + 6 * HOUR_MS)}`],
    ];
    const before = queries.length;
    for (const [label, url] of denied) {
        const reply = await get(url);
        assert.equal(reply.status, 404, label);
        assert.equal(reply.body, '', label);
        assert.equal(reply.headers.get('cache-control'), 'private, no-store', label);
    }
    assert.equal(queries.length, before, 'an invalid link never reaches the database');

    /* A bad link sent with a bearer token falls through to the signed-in route,
       whose own rules still apply (SafeProductImg's recovery path). */
    const tampered = `/api/vendors/products/photos/101?exp=${exp}&sig=${tamperedSig}`;
    assert.equal((await get(tampered, { as: ACCOUNTS.inventory })).status, 200);
    assert.equal((await get(tampered, { as: ACCOUNTS.manager })).status, 404);
    const expiredVendor = `/api/vendor/products/photos/101${signed(101, 'vendor', Date.now() - 6 * HOUR_MS)}`;
    assert.equal((await get(expiredVendor, { as: ACCOUNTS.vendor7 })).status, 200);
    assert.equal((await get(expiredVendor, { as: ACCOUNTS.vendor8 })).status, 404);
    /* /api/photos verifies the same links but still serves approved / ordered only. */
    assert.equal((await get(`/api/photos/101${staffDraft}`)).status, 404);
    assert.equal((await get(`/api/photos/102${signed(102, 'staff')}`)).status, 200);
});

test('signed photo links last 4 to 5 hours, repeat within the hour and need a real secret', () => {
    const base = Date.UTC(2026, 8, 14, 6, 0, 0);
    const at = (offset) => signPrivatePhotoQuery(101, { scope: 'staff', now: base + offset });
    assert.equal(at(1000), at(59 * 60 * 1000), 'one URL per hour, so refetching does not change it');
    assert.notEqual(at(1000), at(HOUR_MS + 1000));

    const now = base + 1000;
    const { exp, sig } = linkParts(at(1000));
    const lifetime = Number(exp) - Math.floor(now / 1000);
    assert.ok(lifetime >= PHOTO_URL_MIN_LIFETIME_SECONDS && lifetime <= PHOTO_URL_MIN_LIFETIME_SECONDS + 3600, String(lifetime));
    const check = (patch) => verifyPrivatePhotoSignature({ scope: 'staff', photoId: '101', exp, sig, now, ...patch });
    assert.equal(check({}), true);
    assert.equal(check({ now: Number(exp) * 1000 - 1000 }), true, 'valid until the last second');
    assert.equal(check({ now: Number(exp) * 1000 }), false, 'expired at exp');
    assert.equal(check({ scope: 'vendor' }), false);
    assert.equal(check({ scope: 'admin' }), false);
    assert.equal(check({ photoId: '102' }), false);
    assert.equal(check({ photoId: '0101' }), false);
    for (const badExp of [`0${exp}`, `${exp}.0`, ` ${exp}`, [exp], Number(exp)]) {
        assert.equal(check({ exp: badExp }), false, JSON.stringify(badExp));
    }
    assert.equal(check({ sig: `${sig}=` }), false);
    assert.equal(signPrivatePhotoQuery('abc', { scope: 'staff' }), '');
    assert.equal(signPrivatePhotoQuery(101, { scope: 'manager' }), '');

    const secret = process.env.JWT_SECRET;
    try {
        process.env.JWT_SECRET = 'short-throwaway';
        assert.equal(signPrivatePhotoQuery(101, { scope: 'staff', now }), '', 'no signing with a weak secret');
        assert.equal(check({}), false);
        process.env.JWT_SECRET = `${secret}-rotated`;
        assert.equal(check({}), false, 'rotating the secret invalidates existing links');
    } finally {
        process.env.JWT_SECRET = secret;
    }
});

test('legacy /api/uploads and /uploads need a signed link for the file\'s photo row, then apply the approved / ordered rule', async () => {
    for (const prefix of ['/api/uploads', '/uploads']) {
        /* OQ-17 (U244): without a link every legacy file is 404, approved ones
           included, answered before any database read. */
        const before = queries.length;
        for (const rel of ['vendor-products/7/11/img-1.webp', 'vendor-products/7/12/img-1.webp', 'vendor-products/8/14/img-1.webp']) {
            const reply = await get(`${prefix}/${rel}`);
            assert.equal(reply.status, 404, `${prefix}/${rel} unsigned`);
            assert.doesNotMatch(reply.body, /LEGACY-/);
            assert.equal(reply.headers.get('cache-control'), 'private, no-store');
        }
        assert.equal(queries.length, before, `${prefix}: no link, no database read`);

        const draft = await get(`${prefix}/vendor-products/7/11/img-1.webp${linkFor(201)}`);
        assert.equal(draft.status, 404, `${prefix} draft, even signed`);
        assert.doesNotMatch(draft.body, /LEGACY-DRAFT/);
        assert.equal((await get(`${prefix}/vendor-products/8/13/img-1.webp${linkFor(203)}`)).status, 404, `${prefix} submitted`);

        const approved = await get(`${prefix}/vendor-products/7/12/img-1.webp${linkFor(202)}`);
        assert.equal(approved.status, 200, `${prefix} approved with its link`);
        assert.equal(approved.body, 'LEGACY-APPROVED');
        assert.equal(approved.headers.get('cache-control'), 'private, no-store', 'express.static adds no public cache header');
        assert.equal((await get(`${prefix}/vendor-products/8/14/img-1.webp${linkFor(204, 'vendor')}`)).body, 'LEGACY-ORDERED');
        assert.equal((await get(`${prefix}/vendor-products/7/12/img-1.webp${linkFor(204)}`)).status, 404, 'a link for another photo row');

        /* Product 12 is vendor 7's; a path naming vendor 8 is not its photo. */
        assert.equal((await get(`${prefix}/vendor-products/8/12/img-1.webp${linkFor(202)}`)).status, 404);
        /* Anything that is not a vendor product photo path is never served. */
        assert.equal((await get(`${prefix}/other/private-note.txt${linkFor(202)}`)).status, 404);
        assert.equal((await get(`${prefix}/vendor-products/7/11/${linkFor(201)}`)).status, 404);
        /* Encoded traversal from an approved product into a draft one resolves
           to the draft's path and is checked as the draft. */
        assert.equal((await get(`${prefix}/vendor-products/7/12/..%2F11%2Fimg-1.webp${linkFor(202)}`)).status, 404);
        assert.equal((await get(`${prefix}/vendor-products/7/12/%E0%A4%A${linkFor(202)}`)).status, 404, 'malformed escapes');
        assert.equal((await get(`${prefix}/vendor-products/7/12/img-1.webp${linkFor(202)}`, { method: 'POST' })).status, 404);
        /* A permitted photo that is not on disk is a plain 404 without a fallback URL. */
        assert.equal((await get(`${prefix}/vendor-products/7/12/img-9.webp${linkFor(209)}`)).status, 404);
    }
});

test('the dev fallback redirect only ever applies to a permitted, signed photo', async () => {
    const link = linkFor(209);
    const missing = await get(`/fallback/vendor-products/7/12/img-9.webp${link}`, { redirect: 'manual' });
    assert.equal(missing.status, 302);
    assert.equal(missing.headers.get('location'), `http://upload-fallback.invalid/uploads/vendor-products/7/12/img-9.webp${link}`);
    assert.equal((await get('/fallback/vendor-products/7/12/img-9.webp', { redirect: 'manual' })).status, 404, 'never redirected without a link');
    const draft = await get(`/fallback/vendor-products/7/11/img-9.webp${link}`, { redirect: 'manual' });
    assert.equal(draft.status, 404, 'a draft photo is never redirected to production');
    assert.equal((await get(`/fallback/other/private-note.txt${link}`, { redirect: 'manual' })).status, 404);
});

test('legacy upload path parser only accepts vendor-products/<vendor>/<product>/<file>', () => {
    assert.deepEqual(resolveLegacyUploadProduct('/vendor-products/7/12/img-1.webp'),
        { rel: 'vendor-products/7/12/img-1.webp', vendorId: 7, productId: 12 });
    assert.deepEqual(resolveLegacyUploadProduct('/vendor-products/7/12/..%2F11%2Fimg-1.webp'),
        { rel: 'vendor-products/7/11/img-1.webp', vendorId: 7, productId: 11 });
    for (const bad of [
        '/uploads/vendor-products/7/12/img-1.webp', '/vendor-products/7/img-1.webp',
        '/vendor-products/0/12/img-1.webp', '/vendor-products/7/12/a/img-1.webp',
        '/vendor-products/7/12/../../../../etc/passwd', '/Vendor-Products/7/12/img-1.webp',
        '/vendor-products/7/99999999999/img-1.webp', '/vendor-products/7/12/%00.webp', '/%E0%A4%A',
    ]) assert.equal(resolveLegacyUploadProduct(bad), null, bad);
});

test('server.js serves photos and both uploads mounts only through the gated routers', () => {
    const source = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
    assert.match(source, /app\.use\('\/api\/photos',\s*photoRoutes\);/);
    assert.match(source, /app\.use\('\/api\/uploads',\s*legacyUploads\);/);
    assert.match(source, /app\.use\('\/uploads',\s*legacyUploads\);/);
    assert.match(source, /const legacyUploads = createLegacyUploadsRouter\(/);
    assert.doesNotMatch(source, /express\.static\(/, 'no ungated static mount remains');
});
