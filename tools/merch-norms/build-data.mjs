/* Builds the local merch-norms data for all of Gold Plain (new codes).  LOCAL ONLY.
 *
 * Inputs (all local, nothing is read from or written to a database):
 *   ../../stock-mapping/gold-plain-codes.json  GOLD PLAIN tree from "NEW CATEGORY UPDATE" Excel
 *   ../../stock-mapping/gold-plain-tags.csv    today's Gold Plain tags, resolved by code (gp_resolve.py)
 *   ./site-original/gold-plain-data.js         merch site's Gold Plain file (group fields + wrapper shape)
 *
 * Outputs:
 *   ./data/gold-plain-data.js   the merch site's Gold Plain categories, rebuilt from the Excel:
 *                               one category per product × gender (the merch site's divisions and
 *                               slabs), rows = MFG / Design, norms empty
 *   ./data/stock-current.json   the /api/local-stock/current snapshot (records + pending)
 *   ./data/stock-history.json   the /api/local-stock/history list
 *
 * Source of truth is the Excel + JewelDB stock. The merch site gives only the
 * layout, the category divisions and the weight slabs.
 *
 * Run: node tools/merch-norms/build-data.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const OUT = path.join(HERE, 'data');
fs.mkdirSync(OUT, { recursive: true });

const BRANCHES = ['CHK', 'MMK', 'DLK', 'PRA', 'DRG', 'JMI', 'N18', 'GBA'];
const HEAD_OFFICE = 'KHO';
const LOCS = [...BRANCHES, HEAD_OFFICE];
const GROUP = 'gold-plain';
const STOCK_DATE = process.env.STOCK_DATE || '2026-12-09';

/* Slabs, as the merch site has them for each division. */
const steps = (step, last, top) => {
    const out = [];
    for (let f = 0; f < last; f += step) out.push([f, f + step]);
    return [...out, [last, top]];
};
const S_5_35 = steps(5, 35, 100);
const S_CHAIN = steps(5, 60, 100);
const S_2_5 = steps(2.5, 20, 100);

/* The merch site's divisions: one category per Excel product × gender code. */
const CATS = [
    { name: 'BABY BANGLE', product: 'BE', gender: '1238', slabs: [[0, 5], [5, 10], [10, 1000]] },
    { name: 'BANGLE GENTS', product: 'BE', gender: '1234', slabs: [[10, 20], [20, 25], [25, 30], [30, 40]] },
    { name: 'BANGLE LADIES', product: 'BE', gender: '1235', slabs: steps(5, 40, 1000) },
    { name: 'BRACELET GENTS', product: 'BT', gender: '1234', slabs: S_5_35 },
    { name: 'BRACELET LADIES', product: 'BT', gender: '1235', slabs: S_5_35 },
    { name: 'CHAIN GENTS', product: 'CH', gender: '1234', slabs: S_CHAIN },
    { name: 'CHAIN LADIES', product: 'CH', gender: '1235', slabs: S_CHAIN },
    { name: 'CHAIN UNISEX', product: 'CH', gender: '1236', slabs: S_CHAIN },
    { name: 'EARRING', product: 'ER', gender: '1235', slabs: S_2_5 },
    { name: 'FINGER RING GENTS', product: 'RG', gender: '1234', slabs: S_2_5 },
    { name: 'FINGER RING LADIES', product: 'RG', gender: '1235', slabs: S_2_5 },
    { name: 'MANGALSUTAR', product: 'MC', gender: '1235', slabs: steps(5, 45, 100) },
    { name: 'NATH', product: 'NH', gender: '1235', slabs: S_5_35 },
    { name: 'PENDANT GENTS', product: 'PA', gender: '1234', slabs: S_5_35 },
    { name: 'PENDANT LADIES', product: 'PA', gender: '1235', slabs: S_5_35 },
    { name: 'PENDANT SET', product: '1P', gender: '1235', slabs: S_5_35 },
    { name: 'SET', product: '2P', gender: '1235', slabs: steps(5, 65, 150) },
    { name: 'TIKKA', product: 'TK', gender: '1235', slabs: S_5_35 },
];

const code = (v) => /-\s*([A-Z0-9]+)\s*$/.exec(String(v ?? '').trim().toUpperCase())?.[1] ?? '';
const round3 = (n) => Math.round(n * 1000) / 1000;
const catKey = (product, gender) => `${product}|${gender}`;

/** Minimal RFC 4180 CSV reader (quoted fields, doubled quotes, BOM). */
const readCsv = (file) => {
    const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
            else if (ch === '"') quoted = false;
            else field += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { row.push(field); field = ''; }
        else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && text[i + 1] === '\n') i += 1;
            row.push(field); rows.push(row); row = []; field = '';
        } else field += ch;
    }
    if (field || row.length) { row.push(field); rows.push(row); }
    const [header, ...body] = rows.filter((r) => r.some((c) => c !== ''));
    return body.map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
};

const tree = JSON.parse(fs.readFileSync(path.join(REPO, 'stock-mapping', 'gold-plain-codes.json'), 'utf8'));
const tags = readCsv(path.join(REPO, 'stock-mapping', 'gold-plain-tags.csv'));
const nwOf = (t) => Number(String(t.nw).replace(/[^0-9.]/g, '')) || 0;

/* ── categories (master) ─────────────────────────────────────────────── */
const SHEET_NORMS = 'Gold Plain · norms (new codes)';
const categories = CATS.map((def, ci) => {
    const rows = tree.filter((t) => code(t.product) === def.product && code(t.gender) === def.gender);
    if (!rows.length) throw new Error(`No Excel rows for ${def.name}`);
    const slabs = def.slabs.map(([from, to], i) => ({
        range: `${from}–${to} g`, from, to, normPcs: null, sourceStatus: 'Not set', sourceRow: i + 2,
    }));
    return {
        id: `${GROUP}:${def.product.toLowerCase()}-${def.gender}`,
        name: def.name,
        slabs,
        sourceRow: 2 + ci * 40,
        sourceSheet: SHEET_NORMS,
        sourceSheetOriginal: 'norms (new codes)',
        sourceTitle: `${rows[0].product} · ${rows[0].gender}`,
        sourceHeaderRow: 3 + ci * 40,
        sourceRowIndices: slabs.map((_, i) => 2 + ci * 40 + i),
        normWeight: null,
        sourceNormTotal: null,
        designRows: rows.map((t, i) => ({
            manufacturer: t.mfg, design: t.design, norms: slabs.map(() => null),
            normTotal: null, normWeight: null, sourceRow: 4 + ci * 40 + i,
        })),
        normPcs: null,
        hasUnsetNorms: true,
        _def: def,
        _excel: { product: rows[0].product, gender: rows[0].gender },
    };
});
const catBy = new Map(categories.map((c) => [catKey(c._def.product, c._def.gender), c]));
for (const t of tree) {
    if (!catBy.has(catKey(code(t.product), code(t.gender)))) throw new Error(`Excel ${t.product} / ${t.gender} has no category`);
}

/* Which category (and design row) each tag belongs to. */
for (const t of tags) {
    const cat = catBy.get(catKey(code(t.excel_product), code(t.status === 'OK' ? t.excel_gender : t.gender))) ?? null;
    t._cat = cat;
    t._row = null;
    if (cat && t.status === 'OK') {
        t._row = cat.designRows.findIndex((r) => r.manufacturer === t.excel_mfg && r.design === t.excel_design);
        if (t._row < 0) throw new Error(`Excel slot not found for tag ${t.tag}`);
    }
}
const mapped = (cat) => tags.filter((t) => t._cat === cat && t._row !== null);
const retagIn = (cat) => tags.filter((t) => t._cat === cat && t._row === null);
const noCategory = tags.filter((t) => !t._cat);
const sumW = (list) => round3(list.reduce((n, t) => n + nwOf(t), 0));
const pct = (part, whole) => (whole ? `${(part / whole * 100).toFixed(1)}%` : '—');
const mfgsOf = (cat) => [...new Set(cat.designRows.map((r) => r.manufacturer))];
const grandW = sumW(tags);

/* Sheet 1 — weight summary: category → MFG → design. */
const sumRows = [['GOLD PLAIN WEIGHT · CATEGORY → MFG → DESIGN'], ['All stock: 8 showrooms + KHO head office · net g (NW)'], [],
    ['CATEGORY', 'MFG TYPE', 'DESIGN', 'PCS', 'NET g', '% OF CATEGORY g', '% OF ALL GOLD PLAIN g']];
const catTotals = [];
for (const cat of categories) {
    const inCat = mapped(cat);
    const catW = sumW(inCat);
    catTotals.push([cat.name, inCat.length, catW, retagIn(cat).length]);
    sumRows.push([cat.name, 'ALL', 'ALL', inCat.length, catW, '100%', pct(catW, grandW)]);
    for (const mfg of mfgsOf(cat)) {
        const inMfg = inCat.filter((t) => t.excel_mfg === mfg);
        sumRows.push([null, mfg, 'ALL', inMfg.length, sumW(inMfg), pct(sumW(inMfg), catW), pct(sumW(inMfg), grandW)]);
        for (const r of cat.designRows.filter((d) => d.manufacturer === mfg)) {
            const inD = inMfg.filter((t) => t.excel_design === r.design);
            sumRows.push([null, null, r.design, inD.length, sumW(inD), pct(sumW(inD), catW), pct(sumW(inD), grandW)]);
        }
    }
    const re = retagIn(cat);
    sumRows.push([null, 'RE-TAG', 'design not in Excel', re.length, sumW(re), '—', pct(sumW(re), grandW)], []);
}
sumRows.push(['RE-TAG · no category (no code / product not in Excel / gender)', null, null, noCategory.length, sumW(noCategory), '—', pct(sumW(noCategory), grandW)], [],
    ['ALL GOLD PLAIN', null, null, tags.length, grandW, '—', '100%']);
const sumSheet = { name: 'Gold Plain · weight summary', sourceName: 'weight summary', sourceWorkbookUrl: null,
    rows: sumRows, rowCount: sumRows.length, columnCount: 7 };

/* Sheet 2 — by showroom: one column per showroom (+ KHO), net g then pieces. */
const byLoc = (list) => LOCS.map((b) => list.filter((t) => t.branch.toUpperCase() === b));
const showRows = [['GOLD PLAIN BY SHOWROOM · CATEGORY → MFG → DESIGN'], ['Net g (NW) per showroom, then pieces per showroom. KHO = head office.'], []];
for (const [label, measure] of [['NET g', sumW], ['PCS', (l) => l.length]]) {
    showRows.push([`${label} BY SHOWROOM`], ['CATEGORY', 'MFG TYPE', 'DESIGN', ...LOCS, 'TOTAL']);
    const line = (a, b, c, list) => showRows.push([a, b, c, ...byLoc(list).map(measure), measure(list)]);
    for (const cat of categories) {
        const inCat = mapped(cat);
        line(cat.name, 'ALL', 'ALL', inCat);
        for (const mfg of mfgsOf(cat)) {
            const inMfg = inCat.filter((t) => t.excel_mfg === mfg);
            line(null, mfg, 'ALL', inMfg);
            for (const r of cat.designRows.filter((d) => d.manufacturer === mfg)) line(null, null, r.design, inMfg.filter((t) => t.excel_design === r.design));
        }
        line(null, 'RE-TAG', 'design not in Excel', retagIn(cat));
    }
    line('RE-TAG · no category', null, null, noCategory);
    line('ALL GOLD PLAIN', null, null, tags);
    showRows.push([]);
}
const showSheet = { name: 'Gold Plain · by showroom', sourceName: 'by showroom', sourceWorkbookUrl: null,
    rows: showRows, rowCount: showRows.length, columnCount: 4 + LOCS.length };

/* Sheet 3 — norm sheet in the merch layout, norms empty. */
const normRows = [['GOLD PLAIN — NORM ALLOCATION BY WEIGHT SLAB × DESIGN'],
    ['Rows from NEW CATEGORY UPDATE (GOLD PLAIN). Norms are not set yet.'], []];
for (const cat of categories) {
    const ranges = cat.slabs.map((s) => s.range);
    normRows.push([`PLAN GOLD — ${cat.name}`], ['PRODUCT', 'SEGMENT', 'mfgr', 'design', ...ranges, 'TOTAL PCS', 'NORM g']);
    cat.designRows.forEach((r, i) => normRows.push([i === 0 ? cat._excel.product : null, i === 0 ? cat._excel.gender : null,
        r.manufacturer, r.design, ...ranges.map(() => null), 'Not set', 'NOT SET']));
    normRows.push([`${cat.name} TOTAL`, null, null, null, ...ranges.map(() => null), 'Not set', 'NOT SET'], []);
}
const normSheet = { name: SHEET_NORMS, sourceName: 'norms (new codes)', sourceWorkbookUrl: null,
    rows: normRows, rowCount: normRows.length, columnCount: Math.max(...normRows.map((r) => r.length)) };

/* Sheet 4 — the mapping: every distinct stock value combination and where it went. */
const mapHeader = ['STOCK PRODUCT', 'STOCK GENDER', 'STOCK MFG', 'STOCK DESIGN', '→ PRODUCT', '→ GENDER', '→ MFG TYPE', '→ DESIGN', 'PCS', 'NET g', 'RULE'];
const mapSection = (title, list) => {
    const groups = new Map();
    for (const t of list) {
        const key = [t.product, t.gender, t.mfg, t.design, t.excel_product, t.excel_gender, t.excel_mfg, t.excel_design, t.rule, t.note].join('\u0000');
        const g = groups.get(key) || { t, pcs: 0, nw: 0 };
        g.pcs += 1; g.nw += nwOf(t);
        groups.set(key, g);
    }
    const sorted = [...groups.values()].sort((a, b) => (a.t.excel_mfg + a.t.excel_design).localeCompare(b.t.excel_mfg + b.t.excel_design) || b.pcs - a.pcs);
    return [[title], mapHeader,
        ...sorted.map(({ t, pcs, nw }) => [t.product, t.gender, t.mfg, t.design, t.excel_product || '—', t.excel_gender || '—',
            t.excel_mfg || '—', t.excel_design || '—', pcs, round3(nw), [t.rule, t.note].filter(Boolean).join(' · ')]),
        ['TOTAL', null, null, null, null, null, null, null, list.length, sumW(list), null], []];
};
const mapRows = [['GOLD PLAIN MAPPING'], ['Rules', 'code after "-"', 'old product code → same family (VL/VG/VB → BE, FL/FG → RG …)', 'FA = FP', 'MFG from design'], [],
    ...categories.flatMap((cat) => mapSection(`MAPPED · ${cat.name}`, mapped(cat))),
    ...categories.flatMap((cat) => (retagIn(cat).length ? mapSection(`RE-TAG · ${cat.name} · design not in Excel`, retagIn(cat)) : [])),
    ...mapSection('RE-TAG · no category (no code / product not in Excel / gender not under product)', noCategory)];
const mapSheet = { name: 'Gold Plain · mapping', sourceName: 'mapping', sourceWorkbookUrl: null,
    rows: mapRows, rowCount: mapRows.length, columnCount: mapHeader.length };

const sheets = [sumSheet, showSheet, normSheet, mapSheet];

/* Group fields come from the merch site's own Gold Plain file. */
const original = fs.readFileSync(path.join(HERE, 'site-original', 'gold-plain-data.js'), 'utf8');
const originalImport = JSON.parse(/const imported = (\{.*\});\r?\n/.exec(original)[1]);
const slabCount = categories.reduce((n, c) => n + c.slabs.length, 0);
const publicCategories = categories.map(({ _def, _excel, ...c }) => c);
const imported = {
    group: {
        ...originalImport.group,
        sourceWorkbookName: 'NEW CATEGORY UPDATE (5).xlsx',
        sourceSha256: crypto.createHash('sha256').update(JSON.stringify(tree)).digest('hex'),
        sourceSheets: sheets.map((s) => s.name),
        sourceOriginalSheets: sheets.map((s) => s.sourceName),
        sourceSlabSheet: SHEET_NORMS,
        snapshotLabel: 'Gold Plain (new codes)',
        sourceNormWeightMeaning: 'Norms are not set yet; they are entered slab by slab in Edit norms.',
        categories: publicCategories,
    },
    sheets,
    sourceStock: { stockRecords: tags.length, goldPlainRecordCount: tags.length, appliedAsActuals: true,
        reason: 'Actuals are today\'s JewelDB Gold Plain tags, mapped by the code after "-" (stock-mapping/gold-plain-tags.csv).' },
    audit: { categoryCount: categories.length, slabCount, knownSlabCount: 0, unsetSlabCount: slabCount, zeroSlabCount: 0,
        partiallyConfiguredCategoryCount: 0, whollyUnsetCategoryCount: categories.length, normPcs: 0, normWeight: 0,
        designMatrixCount: categories.length, designRows: categories.reduce((n, c) => n + c.designRows.length, 0),
        allocationCategoryCount: categories.length, categoriesWithoutAllocation: [], conflicts: [] },
};
const wrapper = original.slice(original.indexOf('\n', original.indexOf('const imported = ')) + 1);
fs.writeFileSync(path.join(OUT, 'gold-plain-data.js'),
    `/* LOCAL: Gold Plain (new codes) for tools/merch-norms. Generated by build-data.mjs. */\n(() => {\n  'use strict';\n  const imported = ${JSON.stringify(imported)};\n${wrapper}`);

/* ── stock snapshot ──────────────────────────────────────────────────── */
const slabOf = (slabs, w) => {
    if (w === null) return null;
    const top = slabs.length - 1;
    const i = slabs.findIndex((s, idx) => w >= s.from && (w < s.to || (idx === top && w <= s.to)));
    return i < 0 ? null : i;
};
const records = new Map(), pending = new Map();
const blank = () => ({ sourcePcs: 0, sourceWeight: 0, categoryMappedPcs: 0, categoryMappedWeight: 0, pendingPcs: 0, pendingWeight: 0,
    categoryPendingPcs: 0, slabPendingPcs: 0, classificationPendingPcs: 0 });
const totals = blank(), hoTotals = blank();
const skipped = [];

for (const t of tags) {
    const branch = t.branch.toUpperCase();
    if (!LOCS.includes(branch)) { skipped.push(t.tag); continue; }
    const nwNum = Number(String(t.nw).replace(/[^0-9.]/g, ''));
    const weight = t.nw !== '' && Number.isFinite(nwNum) ? round3(nwNum) : null;
    const tot = branch === HEAD_OFFICE ? hoTotals : totals;
    tot.sourcePcs += 1; tot.sourceWeight += weight ?? 0;

    const cat = t._cat;
    const slabIndex = cat ? slabOf(cat.slabs, weight) : null;
    let rowIndex = cat ? t._row : null;
    const reason = !cat ? 'category' : slabIndex === null ? 'slab' : rowIndex === null ? 'classification' : null;
    if (reason === 'slab') rowIndex = null;      // the merch site files slab-pending tags outside design rows

    if (cat) {
        tot.categoryMappedPcs += 1; tot.categoryMappedWeight += weight ?? 0;
        const key = [branch, cat.id, slabIndex, rowIndex].join('|');
        const rec = records.get(key) || { collectionId: GROUP, categoryId: cat.id, categoryName: cat.name, branchId: branch,
            slabIndex, rowIndex, pcs: 0, weight: 0 };
        rec.pcs += 1; rec.weight = round3(rec.weight + (weight ?? 0));
        records.set(key, rec);
    }
    if (reason) {
        tot.pendingPcs += 1; tot.pendingWeight += weight ?? 0;
        tot[`${reason}PendingPcs`] += 1;
        const key = [branch, cat?.id ?? '', slabIndex, reason, t.mfg, t.design, t.product].join('|');
        const p = pending.get(key) || { collectionId: GROUP, categoryId: cat?.id ?? null, categoryName: cat?.name ?? null,
            sourceCategory: t.product, branchId: branch, slabIndex, rowIndex: null, reason, mfgType: t.mfg, design: t.design,
            pcs: 0, weight: 0, tagIds: [] };
        p.pcs += 1; p.weight = round3(p.weight + (weight ?? 0)); p.tagIds.push(t.tag);
        pending.set(key, p);
    }
}
for (const tot of [totals, hoTotals]) for (const k of Object.keys(tot)) if (/Weight$/.test(k)) tot[k] = round3(tot[k]);

const fileName = `JewelDB stock · Gold Plain · ${STOCK_DATE} (local).xlsx`;
const id = crypto.createHash('sha256').update(`${fileName}|${tags.length}`).digest('hex');
const uploadId = `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20, 32)}`;
const current = { id: uploadId, fileName, stockDate: STOCK_DATE, uploadedAt: new Date().toISOString(), sha256: id,
    size: fs.statSync(path.join(REPO, 'stock-mapping', 'gold-plain-tags.csv')).size, sourceRows: tags.length,
    totals: { [GROUP]: totals }, headOfficeTotals: { [GROUP]: hoTotals } };
const snapshot = {
    metadata: {
        bins: 'All bins in JewelDB stock (SP_StockReportsAllBranchsInHo)', branchIds: BRANCHES, collectionIds: [GROUP],
        excludedCollections: {}, excludedLocations: {}, headOfficeId: HEAD_OFFICE,
        headOfficeTotals: { [GROUP]: hoTotals },
        mappingRule: 'Code after "-": PRODUCT + GENDER + MFG TYPE + DESIGN from NEW CATEGORY UPDATE; old product codes map to their family (VL/VG/VB → BE, FL/FG → RG …); FA = FP; MFG from design when it disagrees.',
        revision: `local-gold-plain-${uploadId}`, sheetName: 'gold-plain-tags', sourceName: fileName, sourceRows: tags.length,
        sourceSha256: id, stockDate: STOCK_DATE, subtotalRows: 0, taxonomySha256: imported.group.sourceSha256,
        totals: { [GROUP]: totals }, uploadId, uploadedAt: current.uploadedAt, weightBasis: 'NW', weightUnit: 'net g',
    },
    records: [...records.values()],
    pending: [...pending.values()],
};
fs.writeFileSync(path.join(OUT, 'stock-current.json'), JSON.stringify({ current, snapshot }));
fs.writeFileSync(path.join(OUT, 'stock-history.json'), JSON.stringify({ entries: [current], currentId: uploadId }));

console.log(`✓ ${categories.length} categories, ${imported.audit.designRows} design rows, ${slabCount} slabs`);
for (const [n, pcs, g, re] of catTotals) console.log(`  ${n.padEnd(20)} ${String(pcs).padStart(5)} pcs ${g.toFixed(3).padStart(11)} g   re-tag ${re}`);
console.log(`  no category: ${noCategory.length} pcs ${sumW(noCategory)} g`);
console.log(`  showrooms: ${totals.sourcePcs} pcs (${totals.categoryMappedPcs} in categories; pending: ${totals.classificationPendingPcs} design, ${totals.slabPendingPcs} slab, ${totals.categoryPendingPcs} category)`);
console.log(`  head office: ${hoTotals.sourcePcs} pcs; records ${snapshot.records.length}, pending groups ${snapshot.pending.length}${skipped.length ? `; skipped ${skipped.length} tag(s) with other branch codes (${skipped.join(', ')})` : ''}`);
