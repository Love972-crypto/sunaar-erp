/* What Is Sold photos (owner request 4-Oct-2026).
 *
 * The pool is stubbed throughout, so no database is needed:
 *   - a piece's key is the sourceLineKey a send stores on its order line;
 *   - type, size and count are refused before any image is decoded;
 *   - five photos per piece, counted under the piece's advisory lock, so two
 *     uploads at once cannot pass five;
 *   - only the What Is Sold roles list, add, remove and view; the vendor
 *     route serves a photo only while its piece is a line of a sent order of
 *     that vendor, signed link or not;
 *   - the order detail finds every replacement line's photos in one query,
 *     and the PDF prints the first.
 * The HTTP checks drive the real sales router over loopback.
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import sharp from 'sharp';
import { pool } from '../src/config/db.js';
import { signToken } from '../src/utils/jwt.js';
import { apiErrorHandler } from '../src/utils/httpError.js';
import salesRouter from '../src/routes/sales.routes.js';
import { buildReplacementLine } from '../src/services/whatIsSold.service.js';
import {
    MAX_PHOTO_BYTES,
    MAX_PHOTOS_PER_PIECE,
    addWhatIsSoldPhotos,
    checkPhotoFiles,
    deleteWhatIsSoldPhoto,
    findWhatIsSoldPiece,
    listWhatIsSoldPhotos,
    normalizePieceKey,
    pieceSourceLineKey,
    prepareUploadPhotos,
} from '../src/services/whatIsSoldPhotos.service.js';
import {
    signPrivatePhotoQuery,
    signWhatIsSoldPhotoQuery,
    whatIsSoldPhotoUrl,
} from '../src/services/productPhotoLinks.js';
import { getOrder } from '../src/services/vendorOrder.service.js';
import { buildOrderItemPdf } from '../src/services/vendorOrderPdf.service.js';

/* Signed photo links need a secret of at least 32 characters (server.js's
   boot rule); the loopback test contract may supply a shorter throwaway one. */
if (String(process.env.JWT_SECRET || '').length < 32) process.env.JWT_SECRET = 'local-test-only-secret-for-photo-links';

const PIECE = { saleDate: '2026-10-02', branchCode: 'hq1', invoiceNo: ' INV-77 ', tagId: 'tg-0042' };
const PIECE_ROW = {
    source_sale_date: '2026-10-02', branch_code: 'HQ1', invoice_no: 'INV-77', tag_id: 'TG-0042',
};
const result = (rows) => ({ rows, rowCount: rows.length });
const rejectionOf = async (promise) => {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    assert.fail('expected a refusal');
};

/* ─── Piece key ─────────────────────────────────────────────────────── */

test('a piece is keyed by the sourceLineKey a send stores on its order line', () => {
    const piece = normalizePieceKey(PIECE);
    assert.deepEqual(piece, {
        saleDate: '2026-10-02', branchCode: 'HQ1', invoiceNo: 'INV-77', tagId: 'tg-0042', normalizedTagId: 'TG-0042',
    });
    /* The row shape sendWhatIsSoldToVendors passes to buildReplacementLine. */
    const sent = buildReplacementLine({
        source_sale_date_text: '2026-10-02', branch_code: 'HQ1', invoice_no: 'INV-77', normalized_tag_id: 'TG-0042',
    }).sourceLineKey;
    assert.match(sent, /^WIS-[0-9A-F]{32}$/);
    assert.equal(pieceSourceLineKey(piece), sent);
    assert.equal(pieceSourceLineKey(normalizePieceKey({ ...PIECE, tagId: 'TG-0042' })), sent, 'tag case does not change the piece');
    assert.notEqual(pieceSourceLineKey(normalizePieceKey({ ...PIECE, invoiceNo: 'INV-78' })), sent);

    for (const bad of [{}, { ...PIECE, saleDate: '2026-02-30' }, { ...PIECE, branchCode: ' ' }, { ...PIECE, tagId: 'x'.repeat(121) },
        { ...PIECE, saleDate: ['2026-10-02', '2026-10-03'] }]) {
        assert.throws(() => normalizePieceKey(bad), (error) => error.status === 400 && error.code === 'INVALID_PIECE');
    }
});

/* ─── Type, size and count ──────────────────────────────────────────── */

const fileOf = (name, mimetype, bytes = Buffer.from('x')) => ({ originalname: name, mimetype, buffer: bytes, size: bytes.length });

test('type, size and count are refused before any image is decoded', () => {
    assert.throws(() => checkPhotoFiles([]), (error) => error.status === 400 && error.code === 'NO_PHOTOS');
    assert.throws(() => checkPhotoFiles(undefined), (error) => error.code === 'NO_PHOTOS');
    const six = Array.from({ length: MAX_PHOTOS_PER_PIECE + 1 }, (_, index) => fileOf(`p${index}.jpg`, 'image/jpeg'));
    assert.throws(() => checkPhotoFiles(six), (error) => error.status === 400 && error.code === 'PHOTO_LIMIT');
    assert.throws(() => checkPhotoFiles([fileOf('clip.gif', 'image/gif')]), (error) => error.status === 422 && error.code === 'PHOTO_TYPE');
    assert.throws(() => checkPhotoFiles([fileOf('doc.pdf', 'application/pdf')]), (error) => error.code === 'PHOTO_TYPE');
    assert.throws(() => checkPhotoFiles([fileOf('empty.png', 'image/png', Buffer.alloc(0))]), (error) => error.code === 'PHOTO_TYPE');
    assert.throws(() => checkPhotoFiles([{ ...fileOf('big.jpg', 'image/jpeg'), size: MAX_PHOTO_BYTES + 1 }]),
        (error) => error.status === 413 && error.code === 'PHOTO_TOO_LARGE' && /8 MB/.test(error.message));
    const five = Array.from({ length: MAX_PHOTOS_PER_PIECE }, (_, index) => fileOf(`p${index}.webp`, 'image/webp'));
    assert.equal(checkPhotoFiles(five).length, 5);
    assert.equal(MAX_PHOTO_BYTES, 8 * 1024 * 1024);
});

const pngBytes = () => sharp({ create: { width: 8, height: 6, channels: 3, background: { r: 200, g: 120, b: 40 } } }).png().toBuffer();

test('the bytes must really be JPG, PNG or WEBP; accepted photos become WebP', async () => {
    const [prepared] = await prepareUploadPhotos([fileOf('ring.png', 'image/png', await pngBytes())]);
    assert.equal(prepared.mime, 'image/webp');
    assert.equal(prepared.sizeBytes, prepared.buffer.length);
    assert.equal((await sharp(prepared.buffer).metadata()).format, 'webp');

    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 1, g: 2, b: 3 } } }).gif().toBuffer();
    const disguised = await rejectionOf(prepareUploadPhotos([fileOf('looks-like.jpg', 'image/jpeg', gif)]));
    assert.equal(disguised.status, 422);
    assert.equal(disguised.code, 'PHOTO_TYPE');
    assert.match(disguised.message, /“looks-like\.jpg” is not a JPG, PNG or WEBP photo/);
    const text = await rejectionOf(prepareUploadPhotos([fileOf('note.jpg', 'image/jpeg', Buffer.from('not an image'))]));
    assert.equal(text.code, 'PHOTO_TYPE');
});

/* ─── Five per piece, under the piece's lock ────────────────────────── */

/* A shared in-memory photo table and a one-holder advisory lock, so two
   uploads can really run at once. */
const makeStore = (existing = 0) => {
    const store = {
        photos: Array.from({ length: existing }, (_, index) => ({ id: index + 1, sort_order: index })),
        nextId: existing + 1,
        holder: null,
        waiters: [],
        calls: [],
    };
    const release = (client) => {
        if (store.holder !== client) return;
        store.holder = null;
        const next = store.waiters.shift();
        if (next) next();
    };
    store.connect = async () => {
        const client = {
            release: () => release(client),
            query: async (sql, params = []) => {
                store.calls.push({ sql, params });
                if (sql === 'BEGIN') return result([]);
                if (sql === 'COMMIT' || sql === 'ROLLBACK') { release(client); return result([]); }
                if (/pg_advisory_xact_lock\(hashtextextended\(\$1, 2\)\)/.test(sql)) {
                    if (store.holder && store.holder !== client) await new Promise((resolve) => store.waiters.push(resolve));
                    store.holder = client;
                    return result([{}]);
                }
                if (/COUNT\(\*\)::int AS photo_count/.test(sql)) {
                    assert.equal(store.holder, client, 'photos are counted only under the piece lock');
                    const sorts = store.photos.map((photo) => photo.sort_order);
                    return result([{ photo_count: store.photos.length, max_sort: sorts.length ? Math.max(...sorts) : null }]);
                }
                if (/INSERT INTO sales\.what_is_sold_photos/.test(sql)) {
                    assert.equal(store.holder, client);
                    store.photos.push({ id: store.nextId++, sort_order: params[8], params });
                    return result([]);
                }
                if (/FROM sales\.what_is_sold_photos\s+WHERE source_line_key = \$1\s+ORDER BY sort_order, id/.test(sql)) {
                    return result(store.photos.map((photo) => ({ id: String(photo.id), mime_type: 'image/webp', file_size_bytes: 10,
                        sort_order: photo.sort_order, uploaded_by_name: 'Inventory One', created_at: '2026-10-04T05:00:00.000Z' })));
                }
                throw new Error(`Unexpected upload query: ${sql.slice(0, 80)}`);
            },
        };
        return client;
    };
    return store;
};
const fakePrepared = (count) => Array.from({ length: count }, (_, index) => ({ buffer: Buffer.from(`webp-${index}`), mime: 'image/webp', sizeBytes: 6 }));
const uploadWith = (store, count, extra = {}) => addWhatIsSoldPhotos({
    piece: PIECE,
    files: Array.from({ length: count }, (_, index) => fileOf(`p${index}.jpg`, 'image/jpeg')),
    actor: { account_type: 'employee', sub: 21, role: 'inventory', full_name: 'Inventory One' },
}, {
    ensureSchema: async () => {},
    connect: store.connect,
    findPiece: async () => PIECE_ROW,
    prepare: async (files) => fakePrepared(files.length),
    ...extra,
});

test('photos are appended after the existing ones, under the piece lock, with the resolved sale fields', async () => {
    const store = makeStore(3);
    const reply = await uploadWith(store, 2);
    assert.equal(reply.photos.length, 5);
    assert.equal(reply.limit, 5);
    assert.equal(reply.remaining, 0);
    assert.match(reply.photos[0].url, /^\/api\/sales\/what-is-sold\/photos\/1\/image\?exp=\d+&sig=[A-Za-z0-9_-]{43}$/);
    const inserts = store.photos.slice(3);
    assert.deepEqual(inserts.map((photo) => photo.sort_order), [3, 4]);
    const [key, saleDate, branchCode, invoiceNo, tag, bytes, mime, size, , byType, byId, byName] = inserts[0].params;
    assert.equal(key, pieceSourceLineKey(normalizePieceKey(PIECE)));
    assert.deepEqual([saleDate, branchCode, invoiceNo, tag], ['2026-10-02', 'HQ1', 'INV-77', 'TG-0042'],
        'the stored sale fields are the What Is Sold row, not the request');
    assert.deepEqual([bytes.toString(), mime, size], ['webp-0', 'image/webp', 6]);
    assert.deepEqual([byType, byId, byName], ['employee', 21, 'Inventory One']);
    const sqls = store.calls.map((call) => call.sql);
    const lockAt = sqls.findIndex((sql) => /pg_advisory_xact_lock/.test(sql));
    assert.deepEqual(store.calls[lockAt].params, [`what-is-sold:photos:${key}`]);
    assert.ok(lockAt > sqls.indexOf('BEGIN') && lockAt < sqls.findIndex((sql) => /photo_count/.test(sql)), 'lock, then count');
    assert.equal(sqls.at(-1), 'COMMIT');
});

test('a sixth photo is refused and nothing is written', async () => {
    const store = makeStore(4);
    const refused = await rejectionOf(uploadWith(store, 2));
    assert.equal(refused.status, 409);
    assert.equal(refused.code, 'PHOTO_LIMIT');
    assert.equal(refused.message, 'This piece has 4 of 5 photos, so only 1 more can be added.');
    assert.equal(store.photos.length, 4);
    assert.equal(store.calls.some((call) => /INSERT/.test(call.sql)), false);
    assert.equal(store.calls.at(-1).sql, 'ROLLBACK');

    const full = makeStore(5);
    const none = await rejectionOf(uploadWith(full, 1));
    assert.equal(none.message, 'This piece already has 5 photos. Remove one before adding another.');
});

test('two uploads at once cannot pass five: the second counts after the first commits', async () => {
    const store = makeStore(0);
    const outcomes = await Promise.allSettled([uploadWith(store, 3), uploadWith(store, 3)]);
    const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 'PHOTO_LIMIT');
    assert.equal(store.photos.length, 3);
});

test('only a piece the What Is Sold list returns can get photos', async () => {
    const store = makeStore(0);
    let asked = null;
    const refused = await rejectionOf(uploadWith(store, 1, {
        findPiece: async (executor, piece) => { asked = { executor, piece }; return null; },
    }));
    assert.equal(refused.status, 404);
    assert.equal(refused.code, 'PIECE_NOT_FOUND');
    assert.equal(asked.piece.branchCode, 'HQ1');
    assert.equal(typeof asked.executor.query, 'function', 'the piece is resolved inside the locked transaction');
    assert.equal(store.photos.length, 0);

    /* Invalid files never reach the database, nor does sharp run for them. */
    let connected = false;
    const early = await rejectionOf(addWhatIsSoldPhotos({ piece: PIECE, files: [fileOf('a.gif', 'image/gif')] }, {
        connect: async () => { connected = true; }, prepare: async () => assert.fail('no decode'),
    }));
    assert.equal(early.code, 'PHOTO_TYPE');
    assert.equal(connected, false);
});

/* Owner decision 18-Oct-2026: a row is one design, and its representative can
   change while a photo panel is open (its last photo removed, a send). */
test('a photo can go to any piece of its row, stored with that piece\'s own sale fields', async () => {
    const own = { saleDate: '2026-10-02', branchCode: 'HQ1', invoiceNo: 'INV-77', tagId: 'TG-0042' };
    const other = { saleDate: '2026-10-02', branchCode: 'HQ1', invoiceNo: 'INV-78', tagId: 'tg-0043' };
    let asked = null;
    const executor = {
        query: async (text, params) => {
            asked = { text, params };
            return { rows: [{
                source_sale_date: own.saleDate, branch_code: own.branchCode, invoice_no: own.invoiceNo, tag_id: own.tagId,
                product_name: 'RING', piece_keys: [own, other],
            }] };
        },
    };
    const found = await findWhatIsSoldPiece(executor, normalizePieceKey({ ...other, tagId: 'TG-0043' }));
    assert.deepEqual([found.source_sale_date, found.branch_code, found.invoice_no, found.tag_id], ['2026-10-02', 'HQ1', 'INV-78', 'tg-0043']);
    assert.equal(found.product_name, 'RING');
    assert.deepEqual(asked.params.slice(0, 2), ['2026-10-02', '2026-10-02'], 'the list query of that one day');
    assert.match(asked.text, /AS piece_keys/);
    assert.equal((await findWhatIsSoldPiece(executor, normalizePieceKey(own))).invoice_no, 'INV-77');
    assert.equal(await findWhatIsSoldPiece(executor, normalizePieceKey({ ...own, invoiceNo: 'INV-99' })), null, 'a piece of no row');
    assert.equal(await findWhatIsSoldPiece(executor, normalizePieceKey({ ...own, saleDate: '2099-01-01' })), null, 'an open date');
});

test('before the migration a list or delete says storage is not set up, never an empty list', async () => {
    const original = pool.query;
    pool.query = async () => { throw Object.assign(new Error('relation does not exist'), { code: '42P01' }); };
    try {
        for (const call of [() => listWhatIsSoldPhotos(PIECE), () => deleteWhatIsSoldPhoto({ piece: PIECE, photoId: '4' })]) {
            const refused = await rejectionOf(call());
            assert.equal(refused.status, 409);
            assert.equal(refused.code, 'STORAGE_NOT_CONFIGURED');
        }
    } finally {
        pool.query = original;
    }
});

test('a delete is scoped to the piece: another piece\'s photo is not found', async () => {
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params) => {
        calls.push({ sql, params });
        if (/^DELETE FROM sales\.what_is_sold_photos WHERE id = \$1 AND source_line_key = \$2 RETURNING id$/.test(sql)) {
            return result(params[0] === 9 ? [{ id: 9 }] : []);
        }
        if (/WHERE source_line_key = \$1/.test(sql)) return result([]);
        throw new Error(`Unexpected delete query: ${sql}`);
    };
    try {
        const reply = await deleteWhatIsSoldPhoto({ piece: PIECE, photoId: '9' });
        assert.deepEqual(reply, { photos: [], limit: 5, remaining: 5 });
        assert.deepEqual(calls[0].params, [9, pieceSourceLineKey(normalizePieceKey(PIECE))]);
        const missing = await rejectionOf(deleteWhatIsSoldPhoto({ piece: PIECE, photoId: '10' }));
        assert.equal(missing.status, 404);
        assert.equal(missing.code, 'PHOTO_NOT_FOUND');
        const bad = await rejectionOf(deleteWhatIsSoldPhoto({ piece: PIECE, photoId: '0' }));
        assert.equal(bad.code, 'INVALID_PHOTO');
    } finally {
        pool.query = original;
    }
});

/* ─── Routes over loopback ──────────────────────────────────────────── */

const account = (id, accountType, role) => ({
    id, account_type: accountType, role, is_active: true, session_version: 0,
    branch_ids: accountType === 'employee' ? [4] : null, emp_code: accountType === 'employee' ? `E${id}` : null,
});
const ACCOUNTS = {
    admin:          account(1, 'admin', 'admin'),
    super_admin:    account(2, 'admin', 'super_admin'),
    inventory:      account(21, 'employee', 'inventory'),
    manager:        account(22, 'employee', 'manager'),
    branch_manager: account(23, 'employee', 'branch_manager'),
    floor_manager:  account(24, 'employee', 'floor_manager'),
    user:           account(25, 'employee', 'user'),
    vendor7: { ...account(7, 'vendor', 'vendor'), main_categories: ['pjws'] },
    vendor8: { ...account(8, 'vendor', 'vendor'), main_categories: ['pjws'] },
};
const tokenFor = (who) => signToken({
    sub: who.id, account_type: who.account_type, role: who.role,
    branch_ids: who.branch_ids, emp_code: who.emp_code,
    ...(who.account_type === 'vendor' ? { main_categories: who.main_categories } : {}),
});
const findAccount = (type, id) => Object.values(ACCOUNTS).find((who) => who.account_type === type && who.id === Number(id));

/* Photo 501: a line of vendor 7's sent order. 502: vendor 8's sent order.
   503: a line of vendor 7's order that was never sent. 504: not on any order. */
const KEY_A = 'WIS-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const KEY_B = 'WIS-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const KEY_C = 'WIS-CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const PHOTOS = new Map([
    [501, { key: KEY_A, bytes: 'PIECE-A' }],
    [502, { key: KEY_B, bytes: 'PIECE-B' }],
    [503, { key: KEY_C, bytes: 'PIECE-C' }],
    [504, { key: 'WIS-DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD', bytes: 'PIECE-D' }],
]);
const ORDER_LINES = [
    { key: KEY_A, vendorId: 7, sent: true, productId: null },
    { key: KEY_B, vendorId: 8, sent: true, productId: null },
    { key: KEY_C, vendorId: 7, sent: false, productId: null },
];

const queries = [];
const httpQuery = async (sql, params = []) => {
    queries.push({ sql, params });
    if (/FROM admins\b/.test(sql)) return result([findAccount('admin', params[0])].filter(Boolean));
    if (/FROM employees em\b/.test(sql)) return result([findAccount('employee', params[0])].filter(Boolean));
    if (/FROM vendors\.accounts v\s+WHERE v\.id = \$1/.test(sql)) return result([findAccount('vendor', params[0])].filter(Boolean));
    if (/FROM sales\.what_is_sold_photos photo\s+WHERE photo\.id = \$1\s+AND EXISTS/.test(sql)) {
        /* The ownership rule must be in SQL; the stub applies it as PostgreSQL would. */
        assert.match(sql, /oi\.source_line_key = photo\.source_line_key/);
        assert.match(sql, /oi\.product_id IS NULL/);
        assert.match(sql, /o\.vendor_id = \$2/);
        assert.match(sql, /o\.sent_at IS NOT NULL/);
        const [photoId, vendorId] = params;
        const photo = PHOTOS.get(photoId);
        const owned = photo && ORDER_LINES.some((line) => line.key === photo.key && line.productId === null
            && line.vendorId === vendorId && line.sent);
        return result(owned ? [{ id: photoId, file_data: Buffer.from(photo.bytes), mime_type: 'image/webp' }] : []);
    }
    if (/^SELECT id, file_data, mime_type FROM sales\.what_is_sold_photos WHERE id = \$1$/.test(sql)) {
        const photo = PHOTOS.get(params[0]);
        return result(photo ? [{ id: params[0], file_data: Buffer.from(photo.bytes), mime_type: 'image/webp' }] : []);
    }
    if (/FROM sales\.what_is_sold_photos\s+WHERE source_line_key = \$1/.test(sql)) return result([]);
    throw new Error(`Unexpected query in What Is Sold photo fixture: ${sql.slice(0, 80)}`);
};

let server;
let base;
const originalQuery = pool.query;

before(async () => {
    pool.query = httpQuery;
    const app = express();
    app.use(express.json());
    app.use('/api/sales', salesRouter);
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
    await pool.end().catch(() => {});
});

const call = async (urlPath, { as, method = 'GET', body } = {}) => {
    const response = await fetch(`${base}${urlPath}`, {
        method,
        body,
        headers: as ? { Authorization: `Bearer ${tokenFor(as)}` } : {},
    });
    const text = Buffer.from(await response.arrayBuffer()).toString('utf8');
    let json = null;
    try { json = JSON.parse(text); } catch { /* bytes, not JSON */ }
    return { status: response.status, text, json, headers: response.headers };
};
const pieceQuery = new URLSearchParams(PIECE).toString();
const formWith = (files, piece = PIECE) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(piece)) form.append(name, value);
    for (const file of files) form.append('photos', new Blob([file.bytes], { type: file.type }), file.name);
    return form;
};

test('list, upload and delete are for the roles that read and send What Is Sold', async () => {
    assert.equal((await call(`/api/sales/what-is-sold/photos?${pieceQuery}`)).status, 401);
    for (const role of ['manager', 'branch_manager', 'floor_manager', 'user', 'vendor7']) {
        assert.equal((await call(`/api/sales/what-is-sold/photos?${pieceQuery}`, { as: ACCOUNTS[role] })).status, 403, `${role} list`);
        assert.equal((await call('/api/sales/what-is-sold/photos', {
            as: ACCOUNTS[role], method: 'POST', body: formWith([{ bytes: 'x', type: 'image/jpeg', name: 'a.jpg' }]),
        })).status, 403, `${role} upload`);
        assert.equal((await call(`/api/sales/what-is-sold/photos/501?${pieceQuery}`, { as: ACCOUNTS[role], method: 'DELETE' })).status,
            403, `${role} delete`);
        if (role !== 'vendor7') {
            assert.equal((await call('/api/sales/what-is-sold/photos/501/image', { as: ACCOUNTS[role] })).status, 403, `${role} view`);
        }
    }
    for (const role of ['admin', 'super_admin', 'inventory']) {
        const listed = await call(`/api/sales/what-is-sold/photos?${pieceQuery}`, { as: ACCOUNTS[role] });
        assert.equal(listed.status, 200, `${role} list`);
        assert.deepEqual(listed.json, { photos: [], limit: 5, remaining: 5 });
        const view = await call('/api/sales/what-is-sold/photos/501/image', { as: ACCOUNTS[role] });
        assert.equal(view.status, 200, `${role} view`);
        assert.equal(view.text, 'PIECE-A');
        assert.equal(view.headers.get('cache-control'), 'private, no-store');
    }
    assert.equal((await call('/api/sales/what-is-sold/photos/abc/image', { as: ACCOUNTS.admin })).status, 400);
});

test('the upload route refuses wrong types, oversize files and a sixth file in plain words', async () => {
    const png = await pngBytes();
    const six = Array.from({ length: 6 }, (_, index) => ({ bytes: png, type: 'image/png', name: `p${index}.png` }));
    const tooMany = await call('/api/sales/what-is-sold/photos', { as: ACCOUNTS.inventory, method: 'POST', body: formWith(six) });
    assert.equal(tooMany.status, 400);
    assert.deepEqual(tooMany.json, { message: 'A piece can have at most 5 photos.', code: 'PHOTO_LIMIT' });

    const gif = await call('/api/sales/what-is-sold/photos', {
        as: ACCOUNTS.inventory, method: 'POST', body: formWith([{ bytes: 'GIF89a', type: 'image/gif', name: 'clip.gif' }]),
    });
    assert.equal(gif.status, 422);
    assert.equal(gif.json.code, 'PHOTO_TYPE');
    assert.match(gif.json.message, /“clip\.gif” is not a JPG, PNG or WEBP photo/);

    const big = await call('/api/sales/what-is-sold/photos', {
        as: ACCOUNTS.inventory, method: 'POST', body: formWith([{ bytes: Buffer.alloc(MAX_PHOTO_BYTES + 1), type: 'image/jpeg', name: 'big.jpg' }]),
    });
    assert.equal(big.status, 413);
    assert.deepEqual(big.json, { message: 'Each photo must be 8 MB or smaller.', code: 'PHOTO_TOO_LARGE' });

    /* The handler reads the piece from the form fields and the files multer kept. */
    const noPiece = await call('/api/sales/what-is-sold/photos', {
        as: ACCOUNTS.inventory, method: 'POST', body: formWith([{ bytes: png, type: 'image/png', name: 'a.png' }], { saleDate: 'soon' }),
    });
    assert.equal(noPiece.status, 400);
    assert.equal(noPiece.json.code, 'INVALID_PIECE');
    const fake = await call('/api/sales/what-is-sold/photos', {
        as: ACCOUNTS.inventory, method: 'POST', body: formWith([{ bytes: 'not an image', type: 'image/jpeg', name: 'fake.jpg' }]),
    });
    assert.equal(fake.status, 422);
    assert.equal(fake.json.code, 'PHOTO_TYPE');
});

test("vendor photo route: only the vendor whose sent order carries the piece; another vendor's photo is 404", async () => {
    assert.equal((await call('/api/sales/what-is-sold/vendor-photos/501/image')).status, 401);
    const own = await call('/api/sales/what-is-sold/vendor-photos/501/image', { as: ACCOUNTS.vendor7 });
    assert.equal(own.status, 200);
    assert.equal(own.text, 'PIECE-A');
    assert.equal(own.headers.get('cache-control'), 'private, no-store');
    for (const [who, id, label] of [
        ['vendor8', 501, "another vendor's line"],
        ['vendor7', 502, "vendor 8's photo"],
        ['vendor7', 503, 'an order that was never sent'],
        ['vendor7', 504, 'a piece on no order'],
        ['vendor7', 999, 'a missing photo'],
    ]) {
        const reply = await call(`/api/sales/what-is-sold/vendor-photos/${id}/image`, { as: ACCOUNTS[who] });
        assert.equal(reply.status, 404, label);
        assert.equal(reply.text, '', label);
    }
    for (const role of ['admin', 'inventory', 'manager']) {
        assert.equal((await call('/api/sales/what-is-sold/vendor-photos/501/image', { as: ACCOUNTS[role] })).status, 403, role);
    }
    assert.equal((await call('/api/sales/what-is-sold/photos/501/image', { as: ACCOUNTS.vendor7 })).status, 403,
        'the staff route is never a vendor route');
});

test('signed links load without a bearer token, for their own route, photo and vendor only', async () => {
    const staffUrl = whatIsSoldPhotoUrl(501, { audience: 'staff' });
    const vendorUrl = whatIsSoldPhotoUrl(501, { audience: 'vendor', vendorId: 7 });
    assert.match(staffUrl, /^\/api\/sales\/what-is-sold\/photos\/501\/image\?exp=\d+&sig=[A-Za-z0-9_-]{43}$/);
    assert.match(vendorUrl, /^\/api\/sales\/what-is-sold\/vendor-photos\/501\/image\?v=7&exp=\d+&sig=[A-Za-z0-9_-]{43}$/);
    assert.equal(whatIsSoldPhotoUrl(501, { audience: 'vendor' }), null, 'no vendor link without a vendor');

    const plainStaff = await call(staffUrl);
    assert.equal(plainStaff.status, 200);
    assert.equal(plainStaff.text, 'PIECE-A');
    assert.equal(plainStaff.headers.get('cache-control'), 'private, no-store');
    const plainVendor = await call(vendorUrl);
    assert.equal(plainVendor.status, 200);
    assert.equal(plainVendor.text, 'PIECE-A');

    /* A validly signed link for vendor 8 still needs vendor 8's own order line. */
    assert.equal((await call(whatIsSoldPhotoUrl(501, { audience: 'vendor', vendorId: 8 }))).status, 404);

    const params = Object.fromEntries(new URL(vendorUrl, base).searchParams);
    const staffParams = Object.fromEntries(new URL(staffUrl, base).searchParams);
    const catalogLink = signPrivatePhotoQuery(501, { scope: 'staff' });
    const HOUR = 60 * 60 * 1000;
    const denied = [
        ['vendor id changed', `/api/sales/what-is-sold/vendor-photos/501/image?v=8&exp=${params.exp}&sig=${params.sig}`],
        ['vendor id missing', `/api/sales/what-is-sold/vendor-photos/501/image?exp=${params.exp}&sig=${params.sig}`],
        ['vendor id repeated', `/api/sales/what-is-sold/vendor-photos/501/image?v=7&v=7&exp=${params.exp}&sig=${params.sig}`],
        ['another photo', `/api/sales/what-is-sold/vendor-photos/502/image?v=7&exp=${params.exp}&sig=${params.sig}`],
        ['staff link on the vendor route', `/api/sales/what-is-sold/vendor-photos/501/image?v=7&exp=${staffParams.exp}&sig=${staffParams.sig}`],
        ['vendor link on the staff route', `/api/sales/what-is-sold/photos/501/image?exp=${params.exp}&sig=${params.sig}`],
        ['a catalog photo link', `/api/sales/what-is-sold/photos/501/image${catalogLink}`],
        ['moved expiry', `/api/sales/what-is-sold/photos/501/image?exp=${Number(staffParams.exp) + 3600}&sig=${staffParams.sig}`],
        ['expired', `/api/sales/what-is-sold/photos/501/image${signWhatIsSoldPhotoQuery(501, { scope: 'staff', now: Date.now() - 6 * HOUR })}`],
        ['no signature', `/api/sales/what-is-sold/photos/501/image?exp=${staffParams.exp}`],
    ];
    const before = queries.length;
    for (const [label, url] of denied) {
        const reply = await call(url);
        assert.equal(reply.status, 404, label);
        assert.equal(reply.text, '', label);
        assert.equal(reply.headers.get('cache-control'), 'private, no-store', label);
    }
    assert.equal(queries.length, before, 'an invalid link never reaches the database');

    /* With a bearer token a bad link falls through to the signed-in route, whose rules still apply. */
    const tampered = `/api/sales/what-is-sold/vendor-photos/501/image?v=8&exp=${params.exp}&sig=${params.sig}`;
    assert.equal((await call(tampered, { as: ACCOUNTS.vendor7 })).status, 200);
    assert.equal((await call(tampered, { as: ACCOUNTS.vendor8 })).status, 404);
});

/* ─── Order detail and PDF ──────────────────────────────────────────── */

const ORDER = {
    id: 88, order_no: 'VO-202610-0004', vendor_id: 12, vendor_name: 'Vendor Twelve', order_type: 'replacement',
    status: 'sent_to_vendor', sent_at: '2026-10-03T06:00:00.000Z', branch_id: 4,
};
const LINE = (id, productId) => ({
    id, product_id: productId, quantity: 1, snapshot_name: `PIECE ${id}`, snapshot_vendor_tag_id: `VPC-${id}`,
    snapshot_master_category: 'pjws', snapshot_gross_weight: 10, snapshot_net_weight: 9, snapshot_diamond_carat: null,
    snapshot_primary_photo: null, primary_photo_url: null,
});

/* designPhotos: the vendor's own catalog photo of a line's design, the
   fallback for a line without a piece photo (18-Oct-2026). */
const orderQuery = (calls, { lines, piecePhotos = [], pieceError = null, designPhotos = [] }) => async (sql, params = []) => {
    calls.push({ sql, params });
    if (/FROM vendors\.orders o/.test(sql)) return result([{ ...ORDER }]);
    if (/FROM vendors\.order_items oi/.test(sql)) return result(lines.map((line) => ({ ...line })));
    if (/FROM vendors\.product_photos pp/.test(sql)) {
        return result(params[0].map((productId) => ({ product_id: productId, id: 900 + productId, product_status: 'approved' })));
    }
    if (/FROM sales\.what_is_sold_photos photo/.test(sql)) {
        if (pieceError) throw pieceError;
        return result(piecePhotos);
    }
    if (/FROM vendors\.products design/.test(sql)) {
        return result(designPhotos.filter((row) => params[0].includes(row.order_item_id)));
    }
    throw new Error(`Unexpected order query: ${sql.slice(0, 80)}`);
};
const INVENTORY_ACTOR = { role: 'inventory', account_type: 'employee', sub: 19, branch_ids: [] };

test('order detail: every replacement line\'s photos in one query, catalog lines untouched', async () => {
    const calls = [];
    pool.query = orderQuery(calls, {
        lines: [LINE(301, 5), LINE(302, null), LINE(303, null)],
        piecePhotos: [{ order_item_id: 302, photo_id: '41' }, { order_item_id: 302, photo_id: '42' }],
    });
    try {
        const order = await getOrder(88, { actor: INVENTORY_ACTOR });
        const lookups = calls.filter((entry) => /sales\.what_is_sold_photos/.test(entry.sql));
        assert.equal(lookups.length, 1, 'one query for every replacement line');
        assert.deepEqual(lookups[0].params, [88]);
        assert.match(lookups[0].sql, /JOIN vendors\.order_items oi ON oi\.source_line_key = photo\.source_line_key/);
        assert.match(lookups[0].sql, /WHERE oi\.order_id = \$1\s+AND oi\.product_id IS NULL/);
        assert.match(lookups[0].sql, /ORDER BY oi\.id, photo\.sort_order, photo\.id/);
        assert.doesNotMatch(calls.find((entry) => /FROM vendors\.order_items oi/.test(entry.sql)).sql, /source_line_key/,
            'the line read still never selects the private key');

        const [catalog, withPhotos, without] = order.items;
        assert.match(catalog.primary_photo_url, /^\/api\/vendors\/products\/photos\/905\?/);
        assert.equal(Object.hasOwn(catalog, 'photo_urls'), false, 'a catalog line looks exactly as before');
        assert.equal(withPhotos.photo_urls.length, 2);
        assert.match(withPhotos.photo_urls[0], /^\/api\/sales\/what-is-sold\/photos\/41\/image\?exp=\d+&sig=/);
        assert.match(withPhotos.photo_urls[1], /^\/api\/sales\/what-is-sold\/photos\/42\/image\?/);
        assert.equal(withPhotos.primary_photo_url, withPhotos.photo_urls[0]);
        assert.deepEqual(without.photo_urls, []);
        assert.equal(without.primary_photo_url, null);
        for (const item of order.items) assert.equal(Object.hasOwn(item, 'source_line_key'), false);

        calls.length = 0;
        const vendorView = await getOrder(88, { vendorId: 12 });
        assert.match(vendorView.items[1].primary_photo_url, /^\/api\/sales\/what-is-sold\/vendor-photos\/41\/image\?v=12&exp=\d+&sig=/);
        assert.match(vendorView.items[1].photo_urls[1], /\/vendor-photos\/42\/image\?v=12&/);
        assert.equal(vendorView.source_batch_id, undefined);
        for (const item of vendorView.items) assert.equal(Object.hasOwn(item, 'source_line_key'), false);
    } finally {
        pool.query = httpQuery;
    }
});

test('order detail: no replacement line, no lookup; no photo table yet, no photos and no failure', async () => {
    const calls = [];
    pool.query = orderQuery(calls, { lines: [LINE(301, 5)] });
    try {
        await getOrder(88, { actor: INVENTORY_ACTOR });
        assert.equal(calls.some((entry) => /what_is_sold_photos/.test(entry.sql)), false);

        pool.query = orderQuery(calls, {
            lines: [LINE(302, null)],
            pieceError: Object.assign(new Error('relation "sales.what_is_sold_photos" does not exist'), { code: '42P01' }),
        });
        const order = await getOrder(88, { actor: INVENTORY_ACTOR });
        assert.deepEqual(order.items[0].photo_urls, []);
        assert.equal(order.items[0].primary_photo_url, null);

        pool.query = orderQuery(calls, { lines: [LINE(302, null)], pieceError: Object.assign(new Error('down'), { code: '08006' }) });
        await assert.rejects(getOrder(88, { actor: INVENTORY_ACTOR }), /down/, 'any other failure still surfaces');
    } finally {
        pool.query = httpQuery;
    }
});

test('the item PDF prints a replacement line\'s first piece photo', async () => {
    const webp = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 90, g: 60, b: 30 } } }).webp().toBuffer();
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/FROM sales\.what_is_sold_photos photo/.test(sql)) return result([{ order_item_id: 302, file_data: webp }]);
        return result([]);
    };
    try {
        const item = LINE(302, null);
        const { buffer } = await buildOrderItemPdf({ ...ORDER, items: [item] }, item);
        const lookup = calls.find((entry) => /sales\.what_is_sold_photos/.test(entry.sql));
        assert.deepEqual(lookup.params, [[302]]);
        assert.match(lookup.sql, /DISTINCT ON \(oi\.id\)[\s\S]*ORDER BY oi\.id, photo\.sort_order, photo\.id/);
        assert.match(buffer.toString('latin1'), /\/Subtype\s*\/Image/, 'the photo is embedded');
        assert.equal(calls.some((entry) => /FROM vendors\.products design/.test(entry.sql)), false,
            'a piece photo wins: its design is never looked up');
    } finally {
        pool.query = httpQuery;
    }
});

/* 18-Oct-2026: a What Is Sold line without a piece photo shows the vendor's
   own catalog photo of the same design, on the order screens and in the PDF. */
test('order detail and PDF: a line without a piece photo shows its design\'s catalog photo, signed for the viewer', async () => {
    const calls = [];
    pool.query = orderQuery(calls, {
        lines: [LINE(301, null), LINE(302, null), LINE(303, null)],
        piecePhotos: [{ order_item_id: 302, photo_id: '41' }],
        designPhotos: [
            { order_item_id: 301, photo_id: 77, product_status: 'approved' },
            { order_item_id: 302, photo_id: 78, product_status: 'ordered' },
        ],
    });
    try {
        const staff = await getOrder(88, { actor: INVENTORY_ACTOR });
        const design = calls.filter((entry) => /FROM vendors\.products design/.test(entry.sql));
        assert.equal(design.length, 1, 'one design lookup for the whole order');
        assert.deepEqual(design[0].params, [[301, 303]], 'only the lines without a piece photo');
        const [fromDesign, fromPiece, none] = staff.items;
        /* A catalog photo of an approved product, so a signed catalog link on the viewer's route. */
        assert.match(fromDesign.primary_photo_url, /^\/api\/vendors\/products\/photos\/77\?exp=\d+&sig=/);
        assert.deepEqual(fromDesign.photo_urls, [fromDesign.primary_photo_url]);
        assert.match(fromPiece.primary_photo_url, /^\/api\/sales\/what-is-sold\/photos\/41\/image\?/);
        assert.equal(none.primary_photo_url, null);

        const vendorView = await getOrder(88, { vendorId: 12 });
        assert.match(vendorView.items[0].primary_photo_url, /^\/api\/vendor\/products\/photos\/77\?exp=\d+&sig=/);
        assert.match(vendorView.items[1].primary_photo_url, /^\/api\/sales\/what-is-sold\/vendor-photos\/41\/image\?v=12&/);
    } finally {
        pool.query = httpQuery;
    }

    const webp = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 30, g: 90, b: 60 } } }).webp().toBuffer();
    const pdfCalls = [];
    pool.query = async (sql, params = []) => {
        pdfCalls.push({ sql, params });
        if (/FROM sales\.what_is_sold_photos photo/.test(sql)) return result([]);
        if (/FROM vendors\.products design/.test(sql)) return result([{ order_item_id: 301, file_data: webp, file_path: 'db/x' }]);
        return result([]);
    };
    try {
        const item = LINE(301, null);
        const withDesign = await buildOrderItemPdf({ ...ORDER, items: [item] }, item);
        const lookup = pdfCalls.find((entry) => /FROM vendors\.products design/.test(entry.sql));
        assert.deepEqual(lookup.params, [[301]]);
        assert.match(lookup.sql, /SELECT DISTINCT ON \(design\.order_item_id\) design\.order_item_id, photo\.file_data, photo\.file_path\s+FROM design/);
        assert.match(withDesign.buffer.toString('latin1'), /\/Subtype\s*\/Image/, 'the design photo is embedded');

        pool.query = async () => result([]);
        const without = await buildOrderItemPdf({ ...ORDER, items: [item] }, item);
        assert.doesNotMatch(without.buffer.toString('latin1'), /\/Subtype\s*\/Image/, 'no design photo, no image');
    } finally {
        pool.query = httpQuery;
    }
});

/* Review fix 19-Oct-2026: only an APPROVED or ORDERED product stands for the
   design, picked first (lowest id); then that product's first photo. A design
   whose only products are draft, submitted, rejected or cancelled — or whose
   picked product has no photo while a cancelled one does — has no photo: the
   query returns no row for it (its SQL was executed on PGlite with exactly
   those rows in the track's scratch check), and the screens and the PDF then
   show none. */
test('a design matched only by a draft, rejected or cancelled product, or by an approved one without a photo, shows no catalog photo', async () => {
    const calls = [];
    /* 301: draft only; 302: rejected only; 303: approved without a photo beside a
       cancelled one with a photo. The database answers no row for any of them. */
    pool.query = orderQuery(calls, { lines: [LINE(301, null), LINE(302, null), LINE(303, null)], designPhotos: [] });
    try {
        for (const scope of [{ actor: INVENTORY_ACTOR }, { vendorId: 12 }]) {
            const order = await getOrder(88, scope);
            for (const item of order.items) {
                assert.equal(item.primary_photo_url, null, `${item.snapshot_name}: no photo`);
                assert.deepEqual(item.photo_urls, []);
            }
        }
        const sql = calls.find((entry) => /FROM vendors\.products design/.test(entry.sql)).sql.replace(/\s+/g, ' ');
        assert.ok(sql.includes("AND design.status IN ('approved', 'ordered') ORDER BY line.id, design.id"),
            'the product is picked among approved and ordered products only, lowest id first');
        assert.doesNotMatch(sql, /draft|submitted|under_review|rejected|cancelled/, 'no lower status is a fallback');
        assert.doesNotMatch(sql, /status IN \('approved', 'ordered'\)\) DESC/, 'status is a filter, not a preference');
        assert.ok(sql.includes('FROM design JOIN vendors.product_photos photo ON photo.product_id = design.id ORDER BY design.order_item_id, photo.sort_order, photo.id'),
            'the photo is the picked product\'s own, after the pick: a product without one gives none');
    } finally {
        pool.query = httpQuery;
    }

    /* No piece photo and no qualifying design photo. */
    pool.query = async () => result([]);
    try {
        const item = LINE(303, null);
        const { buffer } = await buildOrderItemPdf({ ...ORDER, items: [item] }, item);
        assert.doesNotMatch(buffer.toString('latin1'), /\/Subtype\s*\/Image/, 'the PDF prints no photo for it either');
    } finally {
        pool.query = httpQuery;
    }
});
