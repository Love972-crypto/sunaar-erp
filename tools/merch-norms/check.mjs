/* Checks the built merch-norms data.  LOCAL ONLY, no database, no network.
 *
 *   1. totals      per collection: shown tags and net g per showroom equal the raw stock
 *                  (tags of that Category Group with all four codes)
 *   2. site load   the merch site's own scripts accept the generated file; every record points at a
 *                  category, a row and a slab that exist
 *   3. dynamic     on a copy of the stock: a hidden tag that gets codes appears; a new product × gender
 *                  makes its own division; an alias to a code that is not in the master stops the build
 *
 * Run: node tools/merch-norms/check.mjs      (after pull.mjs and build-data.mjs)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { indexMasters, loadAliases, groupIdOf, resolveTag } from './mapping.mjs';
import { readConfig } from '../../backend/src/services/merchNorms/config.js';
import { patchComparison } from './local-patch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, 'data');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const round3 = (n) => Math.round(n * 1000) / 1000;
let failed = 0;
const check = (ok, text) => { console.log(`${ok ? '✓' : '✗'} ${text}`); if (!ok) failed += 1; };

const masters = readJson(path.join(DATA, 'masters.json'));
const cfgFiles = readConfig();
/* A carat collection (Diamond) needs the stock's Carat column; an older data/stock-raw.json has none, and then
   build-data.mjs leaves Diamond out too (its check is the ERP build's own, on a fresh pull). */
const raw0 = readJson(path.join(DATA, 'stock-raw.json'));
const collections = cfgFiles.config.collections.filter((c) => {
    if (c.weight !== 'carat' || raw0.columns.includes('carat')) return true;
    console.log(`\n── ${c.title} ── skipped: data/stock-raw.json (${raw0.stockDate}) has no Carat column`);
    return false;
});
const raw = raw0;
const index = indexMasters(masters);
const aliases = loadAliases(cfgFiles.aliasFile, index);
const col = Object.fromEntries(raw.columns.map((c, i) => [c, i]));
const asTag = (r) => Object.fromEntries(raw.columns.map((c, i) => [c, r[i]]));
const inGroup = (r, cfg) => groupIdOf(r[col.category], index) === String(cfg.groupId);
const statusOf = (r) => resolveTag(asTag(r), index, aliases).status;

const loadBuilt = (dir) => {
    const { current, snapshot } = readJson(path.join(dir, 'stock-current.json'));
    const ctx = {}; ctx.window = ctx; vm.createContext(ctx);
    for (const f of [path.join(HERE, 'site-original', 'data.js'), path.join(dir, 'gold-plain-data.js'), path.join(HERE, 'site-original', 'comparison.js')]) {
        const js = fs.readFileSync(f, 'utf8');
        vm.runInContext(path.basename(f) === 'comparison.js' ? patchComparison(js) : js, ctx);
    }
    return { current, snapshot, ctx, group: (id) => ctx.NORMS_DATA.groups.find((g) => g.id === id) };
};
const built = loadBuilt(DATA);
const LOCS = [...built.snapshot.metadata.branchIds, built.snapshot.metadata.headOfficeId];
const pcsOf = (b, id) => b.snapshot.records.filter((r) => r.collectionId === id).reduce((n, r) => n + r.pcs, 0)
    + b.snapshot.pending.filter((p) => p.collectionId === id && !p.categoryId).reduce((n, p) => n + p.pcs, 0);

const siteCheck = (b, id) => {
    const group = b.group(id);
    let bad = 0;
    for (const c of group.categories) {
        const k = b.ctx.NORMS_COMPARISON.getCategory(id, c.name, LOCS[0]);
        if (!k || !k.matrix || k.matrix.rows.length !== c.designRows.length) bad += 1;
    }
    const byId = new Map(group.categories.map((c) => [c.id, c]));
    const records = b.snapshot.records.filter((r) => r.collectionId === id);
    const badRec = records.filter((r) => {
        const c = byId.get(r.categoryId);
        return !c || c.name !== r.categoryName || (r.rowIndex !== null && !c.designRows[r.rowIndex]) || (r.slabIndex !== null && !c.slabs[r.slabIndex]);
    });
    return { categories: group.categories.length, bad, records: records.length, badRec: badRec.length,
        uniqueNames: new Set(group.categories.map((c) => c.name.toUpperCase())).size === group.categories.length };
};

for (const cfg of collections) {
    console.log(`\n── ${cfg.title} ──`);
    /* 1 ── totals against the raw stock */
    const want = new Map(LOCS.map((b) => [b, { pcs: 0, w: 0 }]));
    let hidden = 0;
    for (const r of raw.rows.filter((x) => inGroup(x, cfg))) {
        if (statusOf(r) === 'hidden') { hidden += 1; continue; }
        const loc = want.get(r[col.branch].toUpperCase());
        if (loc) { loc.pcs += 1; loc.w += Number(String(r[col.nw]).replace(/[^0-9.]/g, '')) || 0; }
    }
    const got = new Map(LOCS.map((b) => [b, { pcs: 0, w: 0 }]));
    for (const r of built.snapshot.records.filter((x) => x.collectionId === cfg.id)) { got.get(r.branchId).pcs += r.pcs; got.get(r.branchId).w += r.weight; }
    for (const p of built.snapshot.pending.filter((x) => x.collectionId === cfg.id && !x.categoryId)) { got.get(p.branchId).pcs += p.pcs; got.get(p.branchId).w += p.weight; }
    for (const b of LOCS) {
        const a = want.get(b), g = got.get(b);
        check(a.pcs === g.pcs && Math.abs(a.w - g.w) < 0.01, `${b}: ${g.pcs} pcs ${round3(g.w)} g (raw stock ${a.pcs} pcs ${round3(a.w)} g)`);
    }
    console.log(`  hidden (no code): ${hidden}`);
    /* 2 ── the merch site's scripts accept the data */
    const s = siteCheck(built, cfg.id);
    check(s.bad === 0 && s.badRec === 0, `site load: ${s.categories} categories (${s.bad} bad), ${s.records} records (${s.badRec} bad)`);
    check(s.uniqueNames, 'category names are unique');

    /* 4 ── stock turn: sales per showroom, counted again from sales-raw.json */
    const turn = built.ctx.LOCAL_TURN?.collections?.[cfg.id];
    const salesFile = path.join(DATA, 'sales-raw.json');
    if (turn && fs.existsSync(salesFile)) {
        const sr = readJson(salesFile);
        const sc = Object.fromEntries(sr.columns.map((c, i) => [c, i]));
        const cats = new Map(built.group(cfg.id).categories.map((c) => [c.id, c]));
        const wantS = new Map(LOCS.map((b) => [b, { pcs: 0, w: 0 }]));
        for (const r of sr.rows) {
            if (!r[sc.snap] || groupIdOf(r[sc.category], index) !== String(cfg.groupId)) continue;
            const t = Object.fromEntries(sr.columns.map((c, i) => [c, r[i]]));
            const res = resolveTag(t, index, aliases);
            const { product, gender } = res.eff ?? {};
            const cat = res.status !== 'hidden' && product && gender ? cats.get(`${cfg.id}:p${product.id}-g${gender.id}`) : null;
            const loc = wantS.get(String(r[sc.branch]).toUpperCase());
            const w = Number(String(r[sc.nw]).replace(/[^0-9.]/g, ''));
            const top = cat ? cat.slabs.length - 1 : -1;
            const inSlab = cat && r[sc.nw] !== '' && cat.slabs.some((s, i) => w >= s.from && (w < s.to || (i === top && w <= s.to)));
            if (!loc || !inSlab) continue;
            const qty = Number(r[sc.qty]) || 0;
            loc.pcs += qty; loc.w += Math.sign(qty || 1) * w;
        }
        const gotS = new Map(LOCS.map((b) => [b, { pcs: 0, w: 0 }]));
        for (const c of Object.values(turn.categories)) for (const [b, , , p, w] of c.cells) { gotS.get(b).pcs += p; gotS.get(b).w += w; }
        const okAll = LOCS.every((b) => wantS.get(b).pcs === gotS.get(b).pcs && Math.abs(wantS.get(b).w - gotS.get(b).w) < 0.05);
        check(okAll, `stock turn sales ${sr.from} → ${sr.to}: ${LOCS.map((b) => `${b} ${gotS.get(b).pcs}`).join(', ')} pcs (recounted from sales-raw: ${LOCS.every((b) => wantS.get(b).pcs === gotS.get(b).pcs) ? 'same' : LOCS.map((b) => `${b} ${wantS.get(b).pcs}`).join(', ')})`);
        check(turn.coverage.usedPcs === [...gotS.values()].reduce((n, x) => n + x.pcs, 0), `sales coverage: ${turn.coverage.usedPcs} of ${turn.coverage.soldPcs} pcs sold this year reached a cell (by code)`);
    }
}

/* 5 ── the tag index (fast path, merchNorms/tagIndex.js) traces sales exactly as the one-query trace
        that made sales-raw.json (pull.mjs). Needs data/cache/tag-index.json of the same day
        (written by erp-dev.mjs). */
const indexFile = path.join(DATA, 'cache', 'tag-index.json');
const salesRawFile = path.join(DATA, 'sales-raw.json');
if (fs.existsSync(indexFile) && fs.existsSync(salesRawFile)) {
    console.log('\n── tag index ──');
    const { indexFromJson, traceSales } = await import('../../backend/src/services/merchNorms/tagIndex.js');
    let tagIndex = null;
    try { tagIndex = indexFromJson(fs.readFileSync(indexFile, 'utf8')); } catch (e) { console.log(`  skipped: ${e.message} (erp-dev.mjs builds it again)`); }
    const sr = readJson(salesRawFile);
    if (!tagIndex) { /* skipped */ } else if (tagIndex.upTo !== sr.to) console.log(`  skipped: tag index is up to ${tagIndex.upTo}, sales-raw.json to ${sr.to} (run pull.mjs and erp-dev.mjs on the same day)`);
    else {
        /* sales-raw.json from before the size column is compared on its own columns. */
        const mine = traceSales({ ...sr, rows: sr.rows.map((r) => r.slice(0, 6)) }, tagIndex).rows.map((r) => JSON.stringify(r.slice(0, sr.columns.length))).sort();
        const theirs = sr.rows.map((r) => JSON.stringify(r)).sort();
        const diff = theirs.filter((r, i) => r !== mine[i]).length;
        check(mine.length === theirs.length && diff === 0, `sales traced with the tag index (${tagIndex.tags.size} tags, up to ${tagIndex.upTo}) = the one-query trace: ${theirs.length} lines, ${diff} different`);
    }
}

/* 3 ── dynamic behaviour, on a copy ─────────────────────────────────── */
console.log('\n── dynamic ──');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'merch-check-'));
const build = (env) => spawnSync(process.execPath, [path.join(HERE, 'build-data.mjs')], { env: { ...process.env, ...env }, encoding: 'utf8' });
try {
    const rows = raw.rows.map((r) => [...r]);
    const text = (f, c) => { const m = index[f].byCode.get(c); return `${m.name}-${m.code}`; };
    const ladies = index.gender.byCode.get('1235');
    const changes = [];
    for (const cfg of collections) {
        const mine = rows.filter((r) => inGroup(r, cfg) && LOCS.includes(r[col.branch].toUpperCase()));
        const hiddenRow = mine.find((r) => statusOf(r) === 'hidden');
        const shownRow = mine.find((r) => statusOf(r) === 'ok');
        const first = cfg.divisions[0];
        if (hiddenRow) {
            hiddenRow[col.product] = text('product', first.product); hiddenRow[col.gender] = text('gender', first.gender);
            hiddenRow[col.mfg] = text('mfg', 'BO'); hiddenRow[col.design] = text('design', 'CS');
        }
        /* a product × gender that is neither configured nor in today's stock */
        const used = new Set(built.group(cfg.id).categories.map((c) => c.id));
        const fresh = masters.product.find((p) => p.active && !aliases.product.has(p.code.toUpperCase()) && !used.has(`${cfg.id}:p${p.id}-g${ladies.id}`));
        shownRow[col.product] = `${fresh.name}-${fresh.code}`; shownRow[col.gender] = text('gender', '1235');
        changes.push({ cfg, appeared: !!hiddenRow, newId: `${cfg.id}:p${fresh.id}-g${ladies.id}` });
    }
    const stockFile = path.join(tmp, 'stock-raw.json');
    fs.writeFileSync(stockFile, JSON.stringify({ ...raw, rows }));
    const run = build({ MERCH_STOCK_RAW: stockFile, MERCH_OUT: tmp });
    check(run.status === 0, 'build on the changed copy runs');
    if (run.status === 0) {
        const b2 = loadBuilt(tmp);
        for (const { cfg, appeared, newId } of changes) {
            if (appeared) check(pcsOf(b2, cfg.id) === pcsOf(built, cfg.id) + 1, `${cfg.title}: a tag that gets codes appears by itself (${pcsOf(built, cfg.id)} → ${pcsOf(b2, cfg.id)} pcs)`);
            const cat = b2.group(cfg.id).categories.find((c) => c.id === newId);
            check(!!cat && b2.snapshot.records.some((r) => r.categoryId === newId), `${cfg.title}: new product × gender makes its own division (${cat?.name ?? 'missing'})`);
            const s2 = siteCheck(b2, cfg.id);
            check(s2.bad === 0 && s2.badRec === 0, `${cfg.title}: the changed build still loads in the site scripts`);
        }
    } else console.log(run.stderr.slice(-800));

    const aliasFile = path.join(tmp, 'aliases.json');
    fs.writeFileSync(aliasFile, JSON.stringify({ product: { VL: 'ZZZ9' } }));
    const badRun = build({ MERCH_ALIASES: aliasFile, MERCH_OUT: tmp });
    check(badRun.status !== 0 && /not in the SP master/.test(badRun.stderr), 'an alias to a code that is not in the master stops the build');
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
