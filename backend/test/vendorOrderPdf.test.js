/* Vendor order PDF / ZIP builders.
 *
 * These exercise the whole chain end to end without a database: WebP photo
 * bytes → sharp → JPEG → PDFKit → archiver. The pieces that actually break
 * in this chain are the ones worth asserting — PDFKit cannot embed WebP at
 * all, and the photos in this system are WebP, so a silent conversion
 * regression would ship documents with no images in them.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';

import sharp from 'sharp';

import { pool } from '../src/config/db.js';
import {
    buildOrderPdf,
    buildOrderItemPdf,
    categorySummaryRows,
    itemCardLines,
    itemSpecificationFacts,
    orderFacts,
    piecesLabel,
    streamOrderItemsZip,
    zipFilenameFor,
} from '../src/services/vendorOrderPdf.service.js';
import { buildOrderSummary } from '../src/services/vendorOrderSummary.service.js';

/* A real WebP, the same format vendors.product_photos stores. Pixel noise
   rather than a flat fill so the encoded size resembles a real photograph —
   a solid colour compresses to almost nothing and would make any
   size-based assertion meaningless. */
const webpPhoto = async () => {
    const width = 240;
    const height = 240;
    const raw = Buffer.alloc(width * height * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 37 + (i % 251) * 11) % 256;
    return sharp(raw, { raw: { width, height, channels: 3 } }).webp().toBuffer();
};

const makeItem = (over = {}) => ({
    id: 1,
    product_id: 101,
    quantity: 2,
    snapshot_name: 'EARRING STUDD',
    snapshot_vendor_tag_id: 'TPET-26062DC',
    snapshot_master_category: 'gold-plain',
    snapshot_net_weight: 2.2,
    snapshot_gross_weight: 2.2,
    snapshot_diamond_carat: null,
    snapshot_primary_photo: null,
    ...over,
});

const makeOrder = (items) => ({
    id: 7,
    order_no: 'VO-202608-0012',
    status: 'sent_to_vendor',
    status_display: 'Sent to Vendor',
    order_type: 'catalog',
    vendor_name: 'SHINE SHILPI JEWELLERS PVT LTD.',
    contact_person: 'RUP SINGH',
    vendor_email: 'order@shineshilpi.com',
    vendor_mobile: '9321860700',
    branch_code: 'KHO',
    branch_name: 'Mohali Citi Center 3',
    created_at: '2026-08-20T14:00:27.000Z',
    sent_at: '2026-08-20T14:00:27.000Z',
    manager_remarks: 'Priority order for the festive counter.',
    items,
    summary: buildOrderSummary(items),
});

/* photoByProductId: Map<product_id, Buffer> the stubbed photo table returns. */
const stubPhotos = (photoByProductId = new Map()) => {
    const original = pool.query;
    pool.query = async (sql, params = []) => {
        if (/FROM vendors\.product_photos/i.test(sql)) {
            const ids = Array.isArray(params[0]) ? params[0] : [];
            return {
                rows: ids
                    .filter((id) => photoByProductId.has(id))
                    .map((id) => ({ product_id: id, file_data: photoByProductId.get(id), file_path: null })),
            };
        }
        return { rows: [], rowCount: 0 };
    };
    return () => { pool.query = original; };
};

/* Page objects stay uncompressed in PDFKit output even though content
   streams don't — so the dictionaries are countable. */
const pageCount = (buffer) => (buffer.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;

const isPdf = (buffer) => {
    assert.ok(Buffer.isBuffer(buffer), 'expected a Buffer');
    assert.equal(buffer.subarray(0, 5).toString('latin1'), '%PDF-', 'missing PDF magic bytes');
    assert.ok(buffer.subarray(-1024).toString('latin1').includes('%%EOF'), 'PDF is not terminated');
    /* An empty PDFKit document is ~1.2 KB and still passes the two checks
       above — that is exactly how a "document ended before anything was
       drawn" bug hides. Anything we build carries a header and a table. */
    assert.ok(buffer.length > 3000, `PDF looks empty (${buffer.length} bytes)`);
    assert.ok(pageCount(buffer) >= 1, 'PDF has no page objects');
};

const collect = () => {
    const chunks = [];
    const stream = new Writable({
        write(chunk, _enc, cb) { chunks.push(chunk); cb(); },
    });
    return { stream, buffer: () => Buffer.concat(chunks) };
};

test('the combined order PDF is a valid document', async () => {
    const restore = stubPhotos();
    try {
        const order = makeOrder([makeItem(), makeItem({ id: 2, product_id: 102, snapshot_name: 'RING' })]);
        const { buffer, filename, contentType } = await buildOrderPdf(order);

        isPdf(buffer);
        assert.equal(filename, 'vendor-order-VO-202608-0012.pdf');
        assert.equal(contentType, 'application/pdf');
    } finally { restore(); }
});

/* W10-07 follow-up 15: the order detail deletes vendor_email and vendor_mobile
   for showroom roles (vendorOrder.service.js, W2-06). Their PDF must leave the
   rows out, not print "Email —" as if the vendor had none. */
test('an order without vendor contact keys prints no Email or Mobile rows and is still a valid PDF', async () => {
    const restore = stubPhotos();
    try {
        const order = makeOrder([makeItem()]);
        delete order.vendor_email;
        delete order.vendor_mobile;
        const labels = orderFacts(order).map(([label]) => label);
        assert.equal(labels.includes('Email'), false);
        assert.equal(labels.includes('Mobile'), false);
        assert.deepEqual(labels.slice(0, 3), ['Vendor', 'Contact', 'Branch']);

        const { buffer } = await buildOrderPdf(order);
        isPdf(buffer);
    } finally { restore(); }
});

test('vendor contact rows print when the keys are present, and a blank value still prints as a dash', () => {
    const order = makeOrder([]);
    const full = new Map(orderFacts(order));
    assert.equal(full.get('Email'), order.vendor_email);
    assert.equal(full.get('Mobile'), order.vendor_mobile);

    const blank = new Map(orderFacts({ ...makeOrder([]), vendor_email: '', vendor_mobile: null }));
    assert.equal(blank.has('Email'), true, 'a present but blank key keeps its row ("—" when drawn)');
    assert.equal(blank.has('Mobile'), true);
    assert.equal(blank.get('Email'), '');
    assert.equal(blank.get('Mobile'), null);

    const partial = { ...makeOrder([]) };
    delete partial.vendor_mobile;
    const partialLabels = orderFacts(partial).map(([label]) => label);
    assert.equal(partialLabels.includes('Email'), true);
    assert.equal(partialLabels.includes('Mobile'), false);

    assert.doesNotThrow(() => orderFacts(null));
    assert.deepEqual(orderFacts(null).map(([label]) => label).slice(0, 3), ['Vendor', 'Contact', 'Branch']);
});

test('WebP photos are converted and embedded, not silently dropped', async () => {
    const photo = await webpPhoto();

    const withoutPhoto = await (async () => {
        const restore = stubPhotos();
        try { return (await buildOrderPdf(makeOrder([makeItem()]))).buffer; }
        finally { restore(); }
    })();

    const withPhoto = await (async () => {
        const restore = stubPhotos(new Map([[101, photo]]));
        try { return (await buildOrderPdf(makeOrder([makeItem()]))).buffer; }
        finally { restore(); }
    })();

    isPdf(withPhoto);

    /* DCTDecode is the JPEG filter marker — its presence is the definitive
       proof that sharp converted the WebP and PDFKit embedded the result.
       PDFKit cannot embed WebP at all, so a regression in the sharp step
       shows up here as a document with no image stream. */
    const jpegMarker = Buffer.from('DCTDecode', 'latin1');
    assert.ok(withPhoto.includes(jpegMarker), 'expected a JPEG stream in the PDF');
    assert.ok(!withoutPhoto.includes(jpegMarker), 'photo-less PDF should carry no image stream');
    assert.ok(
        withPhoto.length > withoutPhoto.length,
        `expected an embedded image to add bytes (with: ${withPhoto.length}, without: ${withoutPhoto.length})`,
    );
});

test('a missing photo prints a placeholder instead of failing the download', async () => {
    const restore = stubPhotos();   // photo table returns nothing
    try {
        const { buffer } = await buildOrderPdf(makeOrder([makeItem()]));
        isPdf(buffer);
    } finally { restore(); }
});

test('corrupt photo bytes degrade to a placeholder', async () => {
    const restore = stubPhotos(new Map([[101, Buffer.from('this is not an image')]]));
    try {
        const { buffer } = await buildOrderPdf(makeOrder([makeItem()]));
        isPdf(buffer);
    } finally { restore(); }
});

test('a per-item PDF names itself after the order and vendor product code', async () => {
    const restore = stubPhotos(new Map([[101, await webpPhoto()]]));
    try {
        const order = makeOrder([makeItem()]);
        const { buffer, filename } = await buildOrderItemPdf(order, order.items[0], null, 1);

        isPdf(buffer);
        assert.equal(filename, 'VO-202608-0012-item-001-TPET-26062DC.pdf');
    } finally { restore(); }
});

test('diamond items render without a net weight and gold without a carat', async () => {
    const restore = stubPhotos();
    try {
        const order = makeOrder([
            makeItem({ id: 1, snapshot_master_category: 'diamond-jewellery', snapshot_name: 'SOLITAIRE RING',
                       snapshot_diamond_carat: 0.75, snapshot_net_weight: null }),
            makeItem({ id: 2, product_id: 102, snapshot_diamond_carat: null }),
        ]);
        const { buffer } = await buildOrderPdf(order);
        isPdf(buffer);

        const perItem = await buildOrderItemPdf(order, order.items[0], null, 1);
        isPdf(perItem.buffer);
    } finally { restore(); }
});

test('the items ZIP contains one PDF per line plus the combined document', async () => {
    const restore = stubPhotos(new Map([[101, await webpPhoto()]]));
    try {
        const order = makeOrder([
            makeItem({ id: 1 }),
            makeItem({ id: 2, product_id: 102, snapshot_name: 'RING', snapshot_vendor_tag_id: 'TPNS-26005DC' }),
            makeItem({ id: 3, product_id: 103, snapshot_vendor_tag_id: null }),
        ]);

        const sink = collect();
        await streamOrderItemsZip(order, sink.stream);
        const zip = sink.buffer();

        assert.equal(zip.subarray(0, 2).toString('latin1'), 'PK', 'not a ZIP archive');

        /* Entry names sit in the central directory as plain text. */
        const asText = zip.toString('latin1');
        assert.match(asText, /VO-202608-0012\/VO-202608-0012-item-001-TPET-26062DC\.pdf/);
        assert.match(asText, /VO-202608-0012\/VO-202608-0012-item-002-TPNS-26005DC\.pdf/);
        /* A line with no vendor code still gets a stable, unique name. */
        assert.match(asText, /VO-202608-0012\/VO-202608-0012-item-003-item-3\.pdf/);
        assert.match(asText, /VO-202608-0012\/vendor-order-VO-202608-0012\.pdf/);

        assert.equal(zipFilenameFor(order), 'vendor-order-VO-202608-0012-items.zip');
    } finally { restore(); }
});

test('an order number with unsafe characters cannot escape the archive folder', async () => {
    const restore = stubPhotos();
    try {
        const order = makeOrder([makeItem()]);
        order.order_no = '../../etc/passwd';

        const { filename } = await buildOrderPdf(order);
        assert.doesNotMatch(filename, /\.\./, 'path traversal must not survive into a filename');
        assert.doesNotMatch(filename, /[\\/]/, 'no path separators in a filename');

        const sink = collect();
        await streamOrderItemsZip(order, sink.stream);
        assert.doesNotMatch(sink.buffer().toString('latin1'), /\.\.\/\.\.\/etc/);
    } finally { restore(); }
});

/* U192: the vendor's documents show what is still owed after per-line cancellation. */
test('grid cards and item pages say "N pcs ordered · C cancelled · S to supply" and total on S', async () => {
    const cancelled = makeItem({ quantity: 10, cancelled_qty: 4, snapshot_net_weight: 2, snapshot_gross_weight: 2.5 });
    assert.equal(piecesLabel(cancelled), '10 pcs ordered · 4 cancelled · 6 to supply');
    /* The staff line picture wins over the line record. */
    assert.equal(piecesLabel(makeItem({ quantity: 5, cancelled_qty: 0, line_cancelled_pcs: 5 })), '5 pcs ordered · 5 cancelled · 0 to supply');
    assert.equal(piecesLabel(makeItem({ quantity: 2 })), '2 pcs ordered · 0 cancelled · 2 to supply');
    assert.deepEqual(itemCardLines(cancelled), { pieces: '10 pcs ordered · 4 cancelled · 6 to supply', perPiece: '2.00 g/pc' });
    assert.deepEqual(itemCardLines(makeItem({ snapshot_diamond_carat: 0.75 })).perPiece, '0.750 ct/pc');

    const facts = Object.fromEntries(itemSpecificationFacts(cancelled));
    assert.equal(facts.Pieces, '10 pcs ordered · 4 cancelled · 6 to supply');
    assert.equal(facts['Total net weight (to supply)'], '12.00 g', '2 g × 6 to supply');
    assert.equal(facts['Total gross weight (to supply)'], '15.00 g');
    assert.equal(facts['Total diamond (to supply)'], '—');
    const none = Object.fromEntries(itemSpecificationFacts(makeItem({ quantity: 3, cancelled_qty: 3 })));
    assert.equal(none['Total net weight (to supply)'], '—', 'a fully cancelled line totals nothing');

    const restore = stubPhotos();
    try {
        const order = makeOrder([cancelled, makeItem({ id: 2, product_id: 102, snapshot_name: 'RING', quantity: 3, cancelled_qty: 3 })]);
        isPdf((await buildOrderPdf(order)).buffer);
        isPdf((await buildOrderItemPdf(order, order.items[0], null, 1)).buffer);
    } finally { restore(); }
});

test('the PDF category summary counts pieces to supply with cancelled pieces beside them', () => {
    const summary = buildOrderSummary([
        makeItem({ quantity: 10, cancelled_qty: 4, snapshot_net_weight: 2, snapshot_gross_weight: 2.5 }),
        makeItem({ id: 2, snapshot_name: 'RING', quantity: 3, cancelled_qty: 3, snapshot_net_weight: 1, snapshot_gross_weight: 1 }),
    ]);
    const rows = categorySummaryRows(summary);
    assert.deepEqual(rows[0].cells, ['Category / Product', 'Lines', 'Cancelled', 'To supply', 'Net Wt (g)', 'Gross Wt (g)', 'Diamond (ct)']);
    assert.deepEqual(rows.find((row) => row.kind === 'category').cells, ['Gold Plain  ·  by weight', 2, 7, 6, '12.00', '15.00', '—']);
    assert.deepEqual(rows.at(-1), { kind: 'total', cells: ['Order total', 2, 7, 6, '12.00', '15.00', '—'] });
});

test('an empty order still produces a readable PDF', async () => {
    const restore = stubPhotos();
    try {
        const { buffer } = await buildOrderPdf(makeOrder([]));
        isPdf(buffer);
    } finally { restore(); }
});
