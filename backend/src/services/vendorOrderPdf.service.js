/* ───────────────────────────────────────────────────────────────────────
   Vendor order PDFs.

   Two shapes, both driven off the same authorised order object the Excel
   export uses:

     buildOrderPdf(order)        — one document: cover + category summary +
                                   a photo grid of every line item.
     buildOrderItemPdf(order, i) — one page for a single line: large photo
                                   and full specs, so a karigar can work
                                   from that sheet alone.
     streamOrderItemsZip(...)    — every per-item PDF in one archive. Live
                                   orders reach 250 lines and browsers block
                                   250 sequential downloads, so a ZIP is the
                                   only workable "one click, all items".

   Photos are stored as WebP BYTEA, which PDFKit cannot embed — every image
   goes through sharp to become a right-sized JPEG. That conversion is also
   what keeps a 250-item document from turning into a 40 MB file: the grid
   thumbnails are downscaled hard, the per-item sheets are not.
   ─────────────────────────────────────────────────────────────────── */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import PDFDocument from 'pdfkit';
/* archiver v8 is ESM-native and ships named archive classes — there is no
   default export to import. */
import { ZipArchive } from 'archiver';
import sharp from 'sharp';

import { pool } from '../config/db.js';
import { uploadAbsPath, uploadFileExistsSync } from '../utils/imagePipeline.js';
import {
    buildOrderSummary, CATEGORY_DISPLAY, linePieces, orderHidesWeights, summaryHasWeights, withoutHiddenWeights,
} from './vendorOrderSummary.service.js';
import { catalogDesignPhotoSql, formatIstDateTime } from './vendorOrder.service.js';

const PDF_CONTENT_TYPE = 'application/pdf';
const ZIP_CONTENT_TYPE = 'application/zip';

/* A4 with a 36pt margin — 523pt of usable width. */
const PAGE = { size: 'A4', margin: 36 };
const CONTENT_WIDTH = 595.28 - PAGE.margin * 2;

/* Grid thumbnails stay small on purpose; the per-item sheet is where a
   design is actually inspected. */
const THUMB_PX = 190;
const ITEM_PHOTO_PX = 620;

const INK = {
    text:   '#1b2030',
    muted:  '#6b7280',
    hair:   '#d8dbe4',
    band:   '#f3f4f8',
    accent: '#4f46e5',
};

/* ─── Fonts ─────────────────────────────────────────────────────────────
 * Oswald is the brand face, but it is condensed display type — great for
 * the title and section headings, cramped for dense spec tables. So the
 * document leads with Oswald and sets body copy in Helvetica. If the TTFs
 * are missing (backend deployed without assets/), everything falls back to
 * the built-ins rather than failing the download. */
const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'fonts');

const resolveFont = (file, fallback) => {
    try {
        const abs = path.join(FONT_DIR, file);
        if (fs.existsSync(abs)) return abs;
    } catch { /* fall through to the built-in */ }
    return fallback;
};

const FONT = {
    display:     resolveFont('Oswald-SemiBold.ttf', 'Helvetica-Bold'),
    displayThin: resolveFont('Oswald-Regular.ttf',  'Helvetica'),
    body:        'Helvetica',
    bodyBold:    'Helvetica-Bold',
};

/* ─── Small formatting helpers ──────────────────────────────────────── */

/* Null bytes survive round-trips through the DB and upset PDFKit's text
   metrics — strip them the same way the Excel export does. */
const text = (value) => String(value ?? '').replace(/\u0000/g, '').trim();

/* What the vendor still owes on a line after per-line cancellation (cleanup
   U192), worded as the vendor screen and the Excel export word it. Totals on
   every document count the pieces to supply. */
export const piecesLabel = (item) => {
    const { ordered, cancelled, toSupply } = linePieces(item);
    return `${ordered} pcs ordered · ${cancelled} cancelled · ${toSupply} to supply`;
};

const num = (value, digits = 2) => {
    const number = Number(value);
    return Number.isFinite(number) ? number.toFixed(digits) : '—';
};

/* "2.20 g" / "0.75 ct" / "—" — blank stays blank rather than printing 0.00. */
const measure = (value, unit) => {
    const number = Number(value);
    if (!Number.isFinite(number) || number === 0) return '—';
    return `${number.toFixed(unit === 'ct' ? 3 : 2)} ${unit}`;
};

const categoryLabel = (slug) => CATEGORY_DISPLAY[text(slug).toLowerCase()] || text(slug) || '—';

/** Filesystem-safe slug for archive entry names. */
const safeFileToken = (value, fallback) => (
    text(value).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || fallback
);

/* ─── Photo loading + conversion ────────────────────────────────────── */

/**
 * Primary photo bytes for every line item, keyed by the item's own id.
 *
 * Catalog lines resolve through product_id. Replacement lines carry no
 * catalog product: their photo is the first one staff added to the sold
 * piece on What Is Sold, found through the line's source_line_key in one
 * query for every such line (as getOrder() does for its URLs); without one,
 * the vendor's own catalog photo of the same design (catalogDesignPhotoSql,
 * the photo getOrder() links); otherwise the snapshot file path.
 */
const loadItemPhotoBytes = async (items) => {
    const byItemId = new Map();

    const replacementIds = [...new Set(
        items.filter((item) => !(Number(item?.product_id) > 0))
            .map((item) => Number(item?.id)).filter((id) => Number.isSafeInteger(id) && id > 0),
    )];
    const byLine = new Map();
    if (replacementIds.length) {
        try {
            const { rows } = await pool.query(
                `SELECT DISTINCT ON (oi.id) oi.id AS order_item_id, photo.file_data
                   FROM sales.what_is_sold_photos photo
                   JOIN vendors.order_items oi ON oi.source_line_key = photo.source_line_key
                  WHERE oi.id = ANY($1::int[])
                    AND oi.product_id IS NULL
                  ORDER BY oi.id, photo.sort_order, photo.id`,
                [replacementIds],
            );
            for (const row of rows) if (row.file_data) byLine.set(Number(row.order_item_id), row.file_data);
        } catch (error) {
            /* Before the photo table exists the line prints "No photo". */
            if (error?.code !== '42P01') throw error;
        }
    }

    /* Piece photos always win; only lines without one look up their design. */
    const byDesign = new Map();
    const withoutPiecePhoto = replacementIds.filter((id) => !byLine.has(id));
    if (withoutPiecePhoto.length) {
        const { rows } = await pool.query(catalogDesignPhotoSql('photo.file_data, photo.file_path'), [withoutPiecePhoto]);
        for (const row of rows) {
            const lineId = Number(row.order_item_id);
            if (row.file_data) { byDesign.set(lineId, row.file_data); continue; }
            /* Legacy row whose bytes were never backfilled — try the disk copy. */
            if (row.file_path && uploadFileExistsSync(row.file_path)) {
                try { byDesign.set(lineId, fs.readFileSync(uploadAbsPath(row.file_path))); }
                catch { /* unreadable file — the item just prints without a photo */ }
            }
        }
    }

    const productIds = [...new Set(
        items.map((item) => Number(item?.product_id)).filter((id) => Number.isFinite(id) && id > 0),
    )];

    const byProduct = new Map();
    if (productIds.length) {
        const { rows } = await pool.query(
            `SELECT DISTINCT ON (product_id) product_id, file_data, file_path
               FROM vendors.product_photos
              WHERE product_id = ANY($1::int[])
              ORDER BY product_id, sort_order, id`,
            [productIds],
        );
        for (const row of rows) {
            if (row.file_data) { byProduct.set(row.product_id, row.file_data); continue; }
            /* Legacy row whose bytes were never backfilled — try the disk copy. */
            if (row.file_path && uploadFileExistsSync(row.file_path)) {
                try { byProduct.set(row.product_id, fs.readFileSync(uploadAbsPath(row.file_path))); }
                catch { /* unreadable file — the item just prints without a photo */ }
            }
        }
    }

    for (const item of items) {
        const fromProduct = byProduct.get(Number(item?.product_id));
        if (fromProduct) { byItemId.set(item.id, fromProduct); continue; }
        const fromPiece = byLine.get(Number(item?.id));
        if (fromPiece) { byItemId.set(item.id, fromPiece); continue; }
        const fromDesign = byDesign.get(Number(item?.id));
        if (fromDesign) { byItemId.set(item.id, fromDesign); continue; }

        const snapshot = text(item?.snapshot_primary_photo);
        if (snapshot && uploadFileExistsSync(snapshot)) {
            try { byItemId.set(item.id, fs.readFileSync(uploadAbsPath(snapshot))); }
            catch { /* ignore — photo is decoration, never a reason to fail the export */ }
        }
    }

    return byItemId;
};

/**
 * WebP/PNG/JPEG bytes → a JPEG PDFKit can embed, downscaled to `size`.
 * Returns null when the source is unusable so callers can draw a placeholder.
 */
const toPdfImage = async (bytes, size) => {
    if (!bytes || !bytes.length) return null;
    try {
        return await sharp(bytes)
            .resize(size, size, { fit: 'inside', withoutEnlargement: true })
            /* JPEG has no alpha — flatten transparent PNG/WebP onto white
               instead of letting it render as black. */
            .flatten({ background: '#ffffff' })
            .jpeg({ quality: 78, mozjpeg: true })
            .toBuffer();
    } catch {
        return null;
    }
};

/* ─── Drawing primitives ────────────────────────────────────────────── */

/* Attach the collector BEFORE drawing, but leave doc.end() to the caller —
   ending the document up front closes the stream, and every later draw call
   (notably doc.image) then throws ERR_STREAM_PUSH_AFTER_EOF or is silently
   discarded into an empty file. */
const collectDoc = (doc) => new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
});

const hairline = (doc, y) => {
    doc.save().lineWidth(0.5).strokeColor(INK.hair)
        .moveTo(PAGE.margin, y).lineTo(PAGE.margin + CONTENT_WIDTH, y).stroke().restore();
};

const heading = (doc, label, y) => {
    doc.font(FONT.display).fontSize(12).fillColor(INK.text)
        .text(label.toUpperCase(), PAGE.margin, y, { width: CONTENT_WIDTH, characterSpacing: 0.8 });
    const next = doc.y + 4;
    hairline(doc, next);
    return next + 8;
};

/* Reserve vertical space; start a new page when the block will not fit. */
const ensureRoom = (doc, needed) => {
    const limit = doc.page.height - PAGE.margin;
    if (doc.y + needed > limit) {
        doc.addPage();
        return PAGE.margin;
    }
    return doc.y;
};

const drawBrandHeader = (doc, order, subtitle) => {
    doc.font(FONT.display).fontSize(17).fillColor(INK.text)
        .text('Sunaar The Jeweller', PAGE.margin, PAGE.margin, { width: CONTENT_WIDTH });

    doc.font(FONT.body).fontSize(9).fillColor(INK.muted)
        .text(subtitle, PAGE.margin, doc.y + 1, { width: CONTENT_WIDTH });

    const orderNo = text(order?.order_no) || 'Order';
    const status = text(order?.status_display) || text(order?.status);

    doc.font(FONT.display).fontSize(20).fillColor(INK.accent)
        .text(orderNo, PAGE.margin, doc.y + 8, { width: CONTENT_WIDTH });

    if (status) {
        doc.font(FONT.bodyBold).fontSize(8.5).fillColor(INK.muted)
            .text(status.toUpperCase(), PAGE.margin, doc.y + 1, { width: CONTENT_WIDTH, characterSpacing: 0.6 });
    }

    const y = doc.y + 8;
    hairline(doc, y);
    doc.y = y + 12;
};

/** Two-column label/value block. */
const drawFacts = (doc, pairs, startY) => {
    const colWidth = (CONTENT_WIDTH - 24) / 2;
    let y = startY;
    let rowTop = y;

    pairs.forEach(([label, value], index) => {
        const column = index % 2;
        const x = PAGE.margin + column * (colWidth + 24);
        if (column === 0) rowTop = y;

        doc.font(FONT.body).fontSize(7.5).fillColor(INK.muted)
            .text(text(label).toUpperCase(), x, rowTop, { width: colWidth, characterSpacing: 0.5 });
        doc.font(FONT.bodyBold).fontSize(10).fillColor(INK.text)
            .text(text(value) || '—', x, doc.y + 1, { width: colWidth });

        /* Advance only after the right-hand cell so both columns share a row. */
        if (column === 1 || index === pairs.length - 1) y = Math.max(y, doc.y) + 9;
    });

    return y;
};

/* ─── Category summary table ────────────────────────────────────────── */

/* Pieces and weights are what is still to supply; cancelled pieces beside them (U192). */
const SUMMARY_COLUMNS = [
    { key: 'label',     header: 'Category / Product', width: 150, align: 'left'  },
    { key: 'lines',     header: 'Lines',              width: 40,  align: 'right' },
    { key: 'cancelled', header: 'Cancelled',          width: 52,  align: 'right' },
    { key: 'pieces',    header: 'To supply',          width: 52,  align: 'right' },
    { key: 'net',       header: 'Net Wt (g)',         width: 76,  align: 'right' },
    { key: 'gross',     header: 'Gross Wt (g)',       width: 76,  align: 'right' },
    { key: 'carat',     header: 'Diamond (ct)',       width: 77,  align: 'right' },
];

/* A summary without weights (a What Is Sold order, withoutHiddenWeights) has
   no Net or Gross column at all — never a column of zeros or dashes — and
   their width goes to the name. */
const WEIGHT_COLUMN_KEYS = new Set(['net', 'gross']);
const WEIGHT_COLUMNS_WIDTH = SUMMARY_COLUMNS
    .filter((column) => WEIGHT_COLUMN_KEYS.has(column.key))
    .reduce((sum, column) => sum + column.width, 0);
const SUMMARY_COLUMNS_WITHOUT_WEIGHTS = SUMMARY_COLUMNS
    .filter((column) => !WEIGHT_COLUMN_KEYS.has(column.key))
    .map((column) => (column.key === 'label' ? { ...column, width: column.width + WEIGHT_COLUMNS_WIDTH } : column));

const summaryColumns = (summary) => (summaryHasWeights(summary) ? SUMMARY_COLUMNS : SUMMARY_COLUMNS_WITHOUT_WEIGHTS);

/** The category summary table as cell rows: header, then each category with
 *  its products, then the order total. Pure, so the figures are testable. */
export const categorySummaryRows = (summary) => {
    const weights = summaryHasWeights(summary);
    const cells = (label, bucket) => [
        label,
        bucket.lines,
        bucket.cancelledPieces ?? 0,
        bucket.pieces,
        ...(weights ? [num(bucket.netWeight), num(bucket.grossWeight)] : []),
        bucket.diamondCarat ? num(bucket.diamondCarat, 3) : '—',
    ];
    const rows = [{ cells: summaryColumns(summary).map((column) => column.header), kind: 'header' }];
    for (const category of summary.categories) {
        /* Diamond lines are bought by carat, gold and PJWS by weight — the
           leading figure differs, so both columns are always printed and the
           category header says which one carries the meaning. Without
           weights only a carat category names its measure. */
        const measure = category.measure === 'carat' ? 'carat' : weights ? 'weight' : null;
        rows.push({ cells: cells(measure ? `${category.label}  ·  by ${measure}` : category.label, category), kind: 'category' });
        for (const product of category.products) rows.push({ cells: cells(product.name, product), kind: 'product' });
    }
    rows.push({ cells: cells('Order total', summary.totals), kind: 'total' });
    return rows;
};

const drawSummaryRow = (doc, cells, columns, { bold = false, band = false, indent = 0 } = {}) => {
    const rowHeight = 15;
    const y = ensureRoom(doc, rowHeight + 2);

    if (band) {
        doc.save().fillColor(INK.band)
            .rect(PAGE.margin, y - 2, CONTENT_WIDTH, rowHeight).fill().restore();
    }

    let x = PAGE.margin;
    columns.forEach((column, index) => {
        const value = cells[index];
        doc.font(bold ? FONT.bodyBold : FONT.body).fontSize(8.5).fillColor(INK.text)
            .text(text(value), x + (index === 0 ? indent : 0) + 3, y + 1.5, {
                width: column.width - 6 - (index === 0 ? indent : 0),
                align: column.align,
                lineBreak: false,
                ellipsis: true,
            });
        x += column.width;
    });

    doc.y = y + rowHeight;
};

const drawCategorySummary = (doc, summary) => {
    doc.y = heading(doc, 'Category summary', doc.y);

    const columns = summaryColumns(summary);
    for (const row of categorySummaryRows(summary)) {
        if (row.kind === 'header') drawSummaryRow(doc, row.cells, columns, { bold: true, band: true });
        else if (row.kind === 'category') drawSummaryRow(doc, row.cells, columns, { bold: true });
        else if (row.kind === 'product') drawSummaryRow(doc, row.cells, columns, { indent: 12 });
        else {
            hairline(doc, doc.y + 1);
            drawSummaryRow(doc, row.cells, columns, { bold: true, band: true });
        }
    }

    doc.y += 12;
};

/* ─── Item grid ─────────────────────────────────────────────────────── */

const GRID_COLUMNS = 3;
const GRID_GAP = 10;
const CARD_WIDTH = (CONTENT_WIDTH - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS;
const CARD_PHOTO_HEIGHT = 104;
/* Room for the name, code, category, the pieces line (up to two lines) and the per-piece measure. */
const CARD_HEIGHT = CARD_PHOTO_HEIGHT + 88;

/** The two figure lines under a grid card's photo: what is owed, then the
 *  per-piece measure (carat for a diamond piece, net weight otherwise).
 *  Without weights (a What Is Sold order) a piece with no carat has no
 *  per-piece line: perPiece is null. */
export const itemCardLines = (item, { weights = true } = {}) => {
    const carat = Number(item?.snapshot_diamond_carat);
    const hasCarat = Number.isFinite(carat) && carat > 0;
    if (!weights && !hasCarat) return { pieces: piecesLabel(item), perPiece: null };
    const perPiece = hasCarat
        ? measure(carat, 'ct')
        : measure(item?.snapshot_net_weight, 'g');
    return { pieces: piecesLabel(item), perPiece: `${perPiece}/pc` };
};

const drawItemCard = (doc, { item, image, index, weights }, x, y) => {
    doc.save().lineWidth(0.5).strokeColor(INK.hair)
        .roundedRect(x, y, CARD_WIDTH, CARD_HEIGHT, 5).stroke().restore();

    const innerX = x + 7;
    const innerWidth = CARD_WIDTH - 14;

    if (image) {
        doc.image(image, innerX, y + 7, {
            fit: [innerWidth, CARD_PHOTO_HEIGHT],
            align: 'center',
            valign: 'center',
        });
    } else {
        doc.save().fillColor(INK.band)
            .rect(innerX, y + 7, innerWidth, CARD_PHOTO_HEIGHT).fill().restore();
        doc.font(FONT.body).fontSize(7.5).fillColor(INK.muted)
            .text('No photo', innerX, y + 7 + CARD_PHOTO_HEIGHT / 2 - 5,
                { width: innerWidth, align: 'center' });
    }

    let cursor = y + CARD_PHOTO_HEIGHT + 13;

    doc.font(FONT.bodyBold).fontSize(8.5).fillColor(INK.text)
        .text(`${index}. ${text(item.snapshot_name) || 'Unnamed'}`, innerX, cursor,
            { width: innerWidth, lineBreak: false, ellipsis: true });
    cursor = doc.y + 1;

    doc.font(FONT.body).fontSize(7.5).fillColor(INK.muted)
        .text(text(item.snapshot_vendor_tag_id) || '—', innerX, cursor,
            { width: innerWidth, lineBreak: false, ellipsis: true });
    cursor = doc.y + 1;

    doc.font(FONT.body).fontSize(7.5).fillColor(INK.muted)
        .text(categoryLabel(item.snapshot_master_category), innerX, cursor,
            { width: innerWidth, lineBreak: false, ellipsis: true });
    cursor = doc.y + 3;

    const lines = itemCardLines(item, { weights });
    /* "N pcs ordered · C cancelled · S to supply" may wrap to a second line. */
    doc.font(FONT.bodyBold).fontSize(7.5).fillColor(INK.text)
        .text(lines.pieces, innerX, cursor, { width: innerWidth, height: 20, ellipsis: true });
    cursor = doc.y + 1;
    if (!lines.perPiece) return;
    doc.font(FONT.body).fontSize(7.5).fillColor(INK.muted)
        .text(lines.perPiece, innerX, cursor, { width: innerWidth, lineBreak: false, ellipsis: true });
};

/* How many photos sharp converts at once. Drawing is synchronous and single
   threaded, so the conversions are the whole cost of a large document —
   324 thumbnails one grid-row (3) at a time left most of libvips idle.
   Kept bounded so a big order can't pin every core or hold hundreds of
   decoded bitmaps at once. */
const THUMB_CONCURRENCY = 8;

/** Promise.all with a ceiling on how many run at the same time. */
const mapBounded = async (values, limit, mapper) => {
    const results = new Array(values.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(limit, values.length) }, async () => {
        while (cursor < values.length) {
            const index = cursor++;
            results[index] = await mapper(values[index], index);
        }
    });
    await Promise.all(workers);
    return results;
};

const drawItemGrid = async (doc, items, photoBytes, { weights = true } = {}) => {
    doc.y = heading(doc, `Items (${items.length})`, ensureRoom(doc, 60));

    /* Thumbnails are ~15 KB each after downscaling, so even a 324-line order
       holds only a few MB of converted images — cheap enough to prepare up
       front and let the drawing loop stay synchronous. */
    const images = await mapBounded(
        items,
        THUMB_CONCURRENCY,
        (item) => toPdfImage(photoBytes.get(item.id), THUMB_PX),
    );

    for (let index = 0; index < items.length; index += GRID_COLUMNS) {
        const rowItems = items.slice(index, index + GRID_COLUMNS);
        const y = ensureRoom(doc, CARD_HEIGHT + GRID_GAP);

        rowItems.forEach((item, column) => {
            drawItemCard(
                doc,
                { item, image: images[index + column], index: index + column + 1, weights },
                PAGE.margin + column * (CARD_WIDTH + GRID_GAP),
                y,
            );
        });
        doc.y = y + CARD_HEIGHT + GRID_GAP;
    }
};

/* ─── Page furniture ────────────────────────────────────────────────── */

const stampPageNumbers = (doc, orderNo) => {
    const range = doc.bufferedPageRange();
    for (let index = 0; index < range.count; index++) {
        doc.switchToPage(range.start + index);
        /* Writing into the bottom margin needs the margin lifted, otherwise
           PDFKit "helpfully" starts another page and we loop forever. */
        const bottom = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;
        doc.font(FONT.body).fontSize(7.5).fillColor(INK.muted)
            .text(
                `${orderNo}   ·   Page ${index + 1} of ${range.count}`,
                PAGE.margin,
                doc.page.height - PAGE.margin + 8,
                { width: CONTENT_WIDTH, align: 'center' },
            );
        doc.page.margins.bottom = bottom;
    }
};

/* The header facts of the combined order PDF. The order detail deletes
   vendor_email and vendor_mobile for roles that may not see vendor contacts
   (vendorOrder.service.js, W2-06), so a missing key means "hidden", not
   "blank": the row is left out rather than printed as '—', which would read
   as if the vendor had none. A key that is present but blank still prints '—'. */
const hasField = (order, key) => order !== null && typeof order === 'object' && Object.hasOwn(order, key);

export const orderFacts = (order) => {
    const instructions = order?.order_type === 'replacement'
        ? (order?.vendor_instructions || order?.manager_remarks)
        : order?.manager_remarks;
    return [
        ['Vendor',   order?.vendor_name],
        ['Contact',  order?.contact_person],
        ...(hasField(order, 'vendor_email') ? [['Email', order.vendor_email]] : []),
        ...(hasField(order, 'vendor_mobile') ? [['Mobile', order.vendor_mobile]] : []),
        ['Branch',   [text(order?.branch_code), text(order?.branch_name)].filter(Boolean).join(' — ')],
        ['Created',  formatIstDateTime(order?.created_at)],
        ['Sent',     formatIstDateTime(order?.sent_at)],
        ['Confirmed', formatIstDateTime(order?.confirmed_at)],
        ...(instructions ? [['Instructions', instructions]] : []),
        ...(order?.vendor_remarks ? [['Vendor reply', order.vendor_remarks]] : []),
    ];
};

/** The per-item page's specification block. Totals count the pieces still
 *  to supply (U192); a fully cancelled line totals nothing, printed "—".
 *  Without weights (a What Is Sold order) there are no net or gross rows,
 *  and the diamond rows only for a piece that has a carat. */
export const itemSpecificationFacts = (item, { weights = true } = {}) => {
    const { toSupply } = linePieces(item);
    const net = Number(item?.snapshot_net_weight);
    const gross = Number(item?.snapshot_gross_weight);
    const carat = Number(item?.snapshot_diamond_carat);
    const hasCarat = Number.isFinite(carat) && carat > 0;
    return [
        ['Category',            categoryLabel(item?.snapshot_master_category)],
        ['Pieces',              piecesLabel(item)],
        ...(weights ? [
            ['Net weight / pc',     measure(net, 'g')],
            ['Total net weight (to supply)',   Number.isFinite(net) && net > 0 ? measure(net * toSupply, 'g') : '—'],
            ['Gross weight / pc',   measure(gross, 'g')],
            ['Total gross weight (to supply)', Number.isFinite(gross) && gross > 0 ? measure(gross * toSupply, 'g') : '—'],
        ] : []),
        ...(weights || hasCarat ? [
            ['Diamond / pc',        measure(carat, 'ct')],
            ['Total diamond (to supply)',      hasCarat ? measure(carat * toSupply, 'ct') : '—'],
        ] : []),
    ];
};

/* ─── Public builders ───────────────────────────────────────────────── */

/* Every document of a What Is Sold order prints no gross or net weight, for
   staff too: they forward these files to vendors (withoutHiddenWeights,
   18-Oct-2026). Any other order prints exactly as before. */

/** Whole order: cover, category summary, photo grid of every line. */
export const buildOrderPdf = async (sourceOrder) => {
    const order = withoutHiddenWeights(sourceOrder);
    const weights = !orderHidesWeights(order);
    const items = Array.isArray(order?.items) ? order.items : [];
    const summary = order?.summary || buildOrderSummary(items);
    const photoBytes = await loadItemPhotoBytes(items);

    const doc = new PDFDocument({ ...PAGE, bufferPages: true, info: {
        Title: `Vendor order ${text(order?.order_no)}`,
        Author: 'Sunaar The Jeweller',
    } });
    const done = collectDoc(doc);

    drawBrandHeader(doc, order, 'Vendor purchase order');
    doc.y = drawFacts(doc, orderFacts(order), doc.y);
    doc.y += 6;

    drawCategorySummary(doc, summary);
    if (items.length) await drawItemGrid(doc, items, photoBytes, { weights });

    stampPageNumbers(doc, text(order?.order_no));
    doc.end();

    return {
        buffer: await done,
        filename: `vendor-order-${safeFileToken(order?.order_no, 'order')}.pdf`,
        contentType: PDF_CONTENT_TYPE,
    };
};

/** One line item, one page — big photo plus the full spec block. */
export const buildOrderItemPdf = async (order, item, photoByteMap = null, lineNumber = 1) => {
    const bytes = photoByteMap
        ? photoByteMap.get(item.id)
        : (await loadItemPhotoBytes([item])).get(item.id);
    const image = await toPdfImage(bytes, ITEM_PHOTO_PX);

    const doc = new PDFDocument({ ...PAGE, bufferPages: true, info: {
        Title: `${text(order?.order_no)} — item ${lineNumber}`,
        Author: 'Sunaar The Jeweller',
    } });
    const done = collectDoc(doc);

    drawBrandHeader(doc, order, `Item ${lineNumber} of ${(order?.items || []).length || 1}`);

    doc.font(FONT.display).fontSize(15).fillColor(INK.text)
        .text(text(item.snapshot_name) || 'Unnamed', PAGE.margin, doc.y, { width: CONTENT_WIDTH });
    doc.font(FONT.body).fontSize(9).fillColor(INK.muted)
        .text(text(item.snapshot_vendor_tag_id) || '—', PAGE.margin, doc.y + 1, { width: CONTENT_WIDTH });
    doc.y += 10;

    if (image) {
        const boxHeight = 280;
        doc.image(image, PAGE.margin, doc.y, {
            fit: [CONTENT_WIDTH, boxHeight],
            align: 'center',
            valign: 'center',
        });
        doc.y += boxHeight + 12;
    } else {
        doc.save().fillColor(INK.band).rect(PAGE.margin, doc.y, CONTENT_WIDTH, 90).fill().restore();
        doc.font(FONT.body).fontSize(9).fillColor(INK.muted)
            .text('No photo on file', PAGE.margin, doc.y + 40, { width: CONTENT_WIDTH, align: 'center' });
        doc.y += 102;
    }

    doc.y = heading(doc, 'Specification', doc.y);
    doc.y = drawFacts(doc, itemSpecificationFacts(item, { weights: !orderHidesWeights(order) }), doc.y);

    doc.y += 6;
    doc.y = heading(doc, 'Order', doc.y);
    doc.y = drawFacts(doc, [
        ['Order number', order?.order_no],
        ['Status',       order?.status_display || order?.status],
        ['Vendor',       order?.vendor_name],
        ['Branch',       [text(order?.branch_code), text(order?.branch_name)].filter(Boolean).join(' — ')],
        ['Created',      formatIstDateTime(order?.created_at)],
        ['Sent',         formatIstDateTime(order?.sent_at)],
    ], doc.y);

    stampPageNumbers(doc, text(order?.order_no));
    doc.end();

    const token = safeFileToken(item.snapshot_vendor_tag_id, `item-${lineNumber}`);
    return {
        buffer: await done,
        filename: `${safeFileToken(order?.order_no, 'order')}-item-${String(lineNumber).padStart(3, '0')}-${token}.pdf`,
        contentType: PDF_CONTENT_TYPE,
    };
};

/**
 * Every line item as its own PDF, streamed into one archive.
 *
 * Streamed rather than buffered: a 250-item order is 250 documents, and
 * holding them all in memory before the first byte reaches the client is
 * both slow to start and needlessly heavy.
 */
export const streamOrderItemsZip = async (order, writable) => {
    const items = Array.isArray(order?.items) ? order.items : [];
    const photoBytes = await loadItemPhotoBytes(items);
    const folder = safeFileToken(order?.order_no, 'order');

    const archive = new ZipArchive({ zlib: { level: 6 } });
    const finished = new Promise((resolve, reject) => {
        archive.on('error', reject);
        archive.on('warning', (err) => {
            /* Missing-file warnings are non-fatal for us — nothing is read
               off disk except legacy photos, which already degrade to null. */
            if (err.code !== 'ENOENT') reject(err);
        });
        writable.on('error', reject);
        archive.on('end', resolve);
    });

    archive.pipe(writable);

    for (let index = 0; index < items.length; index++) {
        const { buffer, filename } = await buildOrderItemPdf(order, items[index], photoBytes, index + 1);
        archive.append(buffer, { name: `${folder}/${filename}` });
    }

    /* The combined document rides along so one download answers both
       "give me each item" and "give me the whole order". */
    const combined = await buildOrderPdf(order);
    archive.append(combined.buffer, { name: `${folder}/${combined.filename}` });

    await archive.finalize();
    await finished;
};

export const zipFilenameFor = (order) => `vendor-order-${safeFileToken(order?.order_no, 'order')}-items.zip`;
export { PDF_CONTENT_TYPE, ZIP_CONTENT_TYPE };
