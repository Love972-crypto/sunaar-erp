/* Merch norms — builds the merch site's data from the SP masters, one day's stock and the
 * year's sales.  Pure: no database, no files, no network. Used by /api/stock/merch
 * (merchNorms.service.js) and by tools/merch-norms/build-data.mjs.
 *
 * Mapping is by CODE → master ID only (mapping.js). Nothing is matched by name.
 *
 *   masters    SP_GET_PRODUCT_MAPPING_MASTERS, keyed group / product / gender / mfg / design
 *   stock      { stockDate, pulledAt, columns, rows } — one day's stock tags (source.js)
 *   sales      { from, to, columns, rows } | null — the year's sales up to that day, each sold tag
 *              traced by tag id to its last stock row (sales carry no codes) → stock turn
 *   aliasFile  code → code joins (config/aliases.json)
 *   config     the collections (Category Group ID) and their divisions (config/divisions.json)
 *   excelTrees { [file]: rows } — the owner's Excel tree, used only for the "in Excel?" flag
 *   siteGroups { [groupId]: fields } — the merch site's own group fields (config/site-groups.json)
 *
 * The tree is dynamic: a division is a product ID × gender ID, its rows are the
 * MFG ID × design ID pairs found in the stock and the sales (plus the Excel's rows).
 * A tag whose fields carry no code is left out; it appears by itself once the stock
 * gives it codes. A new product × gender gets its own division ("· auto").
 *
 * Stock turn: Sale = signed sold pcs / net g in (date − 1 year, date]; Turn = Sale ÷ the
 * division's turn number ("turn" or the collection's "defaultTurn"), divided straight in the page:
 * each figure is its own Sale ÷ number, pcs rounded up once at the end, net g not rounded
 * (owner, 2026-12-15). No turn number: Turn = Sale.
 *
 * Returns { catalog, imports, turn, current, snapshot, history, summary }:
 *   catalog   every stock and sold piece with its codes, for the page's Stock photos / Sold views
 *   imports   one entry per collection: the site group + its sheets (window.NORMS_DATA)
 *   turn      window.LOCAL_TURN, or null without sales
 *   current / snapshot / history   the stock API answers the site reads
 */
import crypto from 'node:crypto';
import { indexMasters, loadAliases, groupIdOf, resolveTag, idKey, excelIdKeys, label, idLabel } from './mapping.js';
import { masterCodeLists } from './source.js';
import { isSlabList } from './localSlabs.js';

/* Showrooms when the ERP branch list is not to hand (an old cached read). */
export const BRANCHES = ['CHK', 'MMK', 'DLK', 'PRA', 'DRG', 'JMI', 'N18', 'GBA'];
export const HEAD_OFFICE = 'KHO';
/* Owner 2026-12-16: "joh b new branch aaye gi vo automatically add hone chaiye ar us k norms mmk jse hone chaiye".
   Showrooms = the ERP branch master (core.branches): active and selling (sells), in the ERP's order; the head
   office (KHO, a warehouse) stays a stock-only location. A showroom with no norms of its own in a collection
   (no tab in the norms sheet; no ERP diamond norm at all) takes the norms of NORM_BASE, marked on the page. */
export const NORM_BASE = 'MMK';
/* config.normBase: { from, skip } — skip = showrooms that keep only their own norms (owner: MC3). */
export function normBaseOf(config) {
    const nb = (config && config.normBase) || {};
    return { from: String(nb.from || NORM_BASE).toUpperCase(), skip: (nb.skip || []).map((b) => String(b).toUpperCase()) };
}
export function showroomsOf(branches) {
    if (!Array.isArray(branches) || !branches.length) return BRANCHES;
    const list = branches.filter(([code, , , active, sells]) => code && active && sells && code !== HEAD_OFFICE).map(([code]) => code);
    return list.length ? list : BRANCHES;
}
/* Zone of a showroom: the owner's zones (divisions.json "zones"), else its ERP city through "cityZones",
   else the city itself (a new city is its own zone). */
export function zonesOf(showrooms, branches, config) {
    const city = new Map((branches || []).map(([code, , c]) => [code, String(c || '').trim()]));
    const cityZones = Object.fromEntries(Object.entries(config.cityZones ?? {}).map(([k, v]) => [k.toUpperCase(), v]));
    const out = {};
    for (const b of showrooms) {
        const c = city.get(b) || '';
        const z = (config.zones ?? {})[b] ?? cityZones[c.toUpperCase()] ?? c;
        if (z) out[b] = z;
    }
    return out;
}

const round3 = (n) => Math.round(n * 1000) / 1000;
const pct = (part, whole) => (whole ? `${(part / whole * 100).toFixed(1)}%` : '—');
const sumW = (list) => round3(list.reduce((n, t) => n + (t.weight ?? 0), 0));
const yesNo = (r) => (r.inExcel ? 'yes' : 'NO');
const count = (list, f) => [...list.reduce((m, t) => m.set(f(t), (m.get(f(t)) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]);
const weightOf = (v) => {
    const n = Number(String(v ?? '').replace(/[^0-9.]/g, ''));
    return String(v ?? '') !== '' && Number.isFinite(n) ? round3(n) : null;
};

export const slabOf = (slabs, w) => {
    if (w === null || w === undefined) return null;
    const top = slabs.length - 1;
    const i = slabs.findIndex((s, idx) => w >= s.from && (w < s.to || (idx === top && w <= s.to)));
    return i < 0 ? null : i;
};
const blank = () => ({ sourcePcs: 0, sourceWeight: 0, categoryMappedPcs: 0, categoryMappedWeight: 0, pendingPcs: 0, pendingWeight: 0,
    categoryPendingPcs: 0, slabPendingPcs: 0, classificationPendingPcs: 0 });

export const TURN_RULE = 'Sale = signed sold pcs / net g in (date − 1 year, date], each sold tag traced by tag id to its last stock row and mapped by code. '
    + 'Turn = Sale ÷ turn number, divided straight: each figure (cell, row, total) is its own Sale ÷ number, pcs rounded up once at the end, net g not rounded.';

/* Stock and sold pieces for the page's photo views, small: every text is sent once (strings) and a
   line holds its index. stock line: [collection, tag, branch, category, product, mfg, design, size, nw, coded];
   sold line: [collection, date, tag, branch, qty, nw, category, product, mfg, design, size, coded, vendor]: coded 1 = has its codes, 0 = no code (tag text only), 2 = never in a stock snapshot (no name);
   vendor is the sales report's own vendor name (owner 2026-12-16: the sold analysis shows each vendor).
   vendorStock line: [collection, vendor, branch, category, pcs, nw]: pieces in stock per vendor, as sums only
   (owner 2026-12-16, vendor scorecard: "Sale + stock"; a stock line itself carries no vendor). */
export const CATALOG_STOCK = ['collection', 'tag', 'branch', 'category', 'product', 'mfg', 'design', 'size', 'nw', 'coded'];
export const CATALOG_SOLD = ['collection', 'date', 'tag', 'branch', 'qty', 'nw', 'category', 'product', 'mfg', 'design', 'size', 'coded', 'vendor'];
export const CATALOG_VENDOR_STOCK = ['collection', 'vendor', 'branch', 'category', 'pcs', 'nw'];
function catalogOf(built, window) {
    const strings = [], at = new Map();
    const s = (v) => { const k = String(v ?? '').trim(); let i = at.get(k); if (i === undefined) { i = strings.length; strings.push(k); at.set(k, i); } return i; };
    const stock = [], sold = [], byVendor = new Map();
    built.forEach((b, c) => {
        for (const t of b.catalog.stock) {
            stock.push([c, String(t.tag), s(t.branch), s(t.category), s(t.product), s(t.mfg), s(t.design), s(t.size), t.nw, t.coded]);
            const v = String(t.vendor ?? '').trim().toUpperCase() || 'UNKNOWN', k = `${c}|${v}|${t.branch}|${t.category}`;
            const x = byVendor.get(k) ?? byVendor.set(k, [c, s(v), s(t.branch), s(t.category), 0, 0]).get(k);
            x[4] += 1; x[5] = Math.round((x[5] + Math.abs(t.nw ?? 0)) * 1000) / 1000;
        }
        for (const x of b.catalog.sold) sold.push([c, s(x.date), String(x.tag), s(x.branch), x.qty, x.nw, s(x.category), s(x.product), s(x.mfg), s(x.design), s(x.size), x.coded, s(x.vendor)]);
        delete b.catalog;
    });
    sold.sort((a, b) => (strings[b[1]] < strings[a[1]] ? -1 : strings[b[1]] > strings[a[1]] ? 1 : 0));
    return { ...window, collections: built.map((b) => ({ id: b.id, title: b.title })), strings,
        stockColumns: CATALOG_STOCK, stock, soldColumns: CATALOG_SOLD, sold, vendorStockColumns: CATALOG_VENDOR_STOCK, vendorStock: [...byVendor.values()] };
}

export function buildMerch({ masters, stock, sales: salesRaw = null, aliasFile, config, excelTrees = {}, siteGroups = {}, norms = null, diamondNorms = null, branches = null, localSlabs = null, log = () => {} }) {
    const STOCK_DATE = stock.stockDate;
    const BRANCHES = showroomsOf(branches);
    const LOCS = [...BRANCHES, HEAD_OFFICE];
    const ZONES = zonesOf(BRANCHES, branches, config);
    const branchName = new Map((branches || []).map(([code, name]) => [code, name || code]));
    const BASE = normBaseOf(config), mayBorrow = (b) => b !== BASE.from && !BASE.skip.includes(b);
    const normsFrom = {};   // { [collection id]: { [showroom]: BASE.from } } where a showroom borrows
    const borrow = (coll, b) => { (normsFrom[coll] ??= {})[b] = BASE.from; };
    const index = indexMasters(masters);
    const aliases = loadAliases(aliasFile, index);
    const taxonomySha = crypto.createHash('sha256').update(JSON.stringify([masters.product, masters.gender, masters.mfg, masters.design, aliasFile, config, localSlabs || {}])).digest('hex');

    /* All tags, resolved once by code → ID. */
    const col = Object.fromEntries(stock.columns.map((c, i) => [c, i]));
    const allTags = stock.rows.map((r) => {
        const t = Object.fromEntries(stock.columns.map((c, i) => [c, r[i]]));
        t.weight = weightOf(t.nw);
        t.branch = String(t.branch).toUpperCase();
        t.groupId = groupIdOf(r[col.category], index);
        return t;
    });

    /* Sales: each line carries the NAME-CODE text of the sold tag's last stock row, resolved
       exactly like a stock tag. qty is signed (a return is −1); weight follows the sign of qty,
       the slab uses |nw|. */
    const allSales = (salesRaw?.rows ?? []).map((r) => {
        const s = Object.fromEntries(salesRaw.columns.map((c, i) => [c, r[i]]));
        const qty = Number(s.qty);
        s.qty = Number.isFinite(qty) ? qty : 0;
        s.absWeight = weightOf(s.nw);
        s.weight = s.absWeight === null ? null : round3(Math.sign(s.qty || 1) * s.absWeight);
        s.branch = String(s.branch ?? '').toUpperCase();
        s.traced = !!s.snap;
        s.groupId = s.traced ? groupIdOf(s.category, index) : null;
        return s;
    });

    /* Net pieces sold per tag in the year (a return is −1), for Stock photos: sold, not returned = gone. */
    const netSold = new Map();
    for (const s of allSales) if (s.tag) netSold.set(String(s.tag), (netSold.get(String(s.tag)) ?? 0) + s.qty);

    const buildCollection = (cfg) => {
        const GROUP = cfg.id, TITLE = cfg.title, UP = cfg.title.toUpperCase();
        /* A collection is one Category Group (groupId), or several (groupIds, Diamond: 2 DIAMOND JEWELLERY, 12 STUDED
           SOLITARE, 13 LOOSE SOLITARE). The first group's categories are product × gender; another group's carry its
           name in front ("STUDED SOLITARE · RING LADIES") and a division id of their own. */
        const groupIds = (cfg.groupIds ?? [cfg.groupId]).map(String);
        const groupRows = groupIds.map((g) => index.group.byId.get(g));
        groupIds.forEach((g, i) => { if (!groupRows[i]) throw new Error(`divisions.json: ${GROUP} group ${g} is not in the Category Group master`); });
        const groupRow = groupRows[0];
        const inGroup = new Set(groupRows.map((g) => String(g.id)));
        const PRIMARY = String(groupRow.id);
        const gidOf = (t) => String(t.groupId);
        /* Diamond (weight: "carat"): slabs, weights and sums by the tag's diamond ct (stock "Carat"); else net g (NW). */
        const UNIT = cfg.unit ?? 'g';
        const CARAT = cfg.weight === 'carat';
        const ctOf = (v) => { const t = String(v ?? '').trim(); const n = Number(t); return t !== '' && Number.isFinite(n) ? round3(n) : null; };
        /* productAliases: false (Diamond, owner 2026-12-19): the stock's own product code, without the aliases.json
           product joins (those fold the gold codes, e.g. FL → RG); the diamond codes are the ERP's own norm products. */
        const al = cfg.productAliases === false ? { ...aliases, product: new Map(), genderByProduct: new Map() } : aliases;
        /* byGender: false (Diamond, owner: "Sirf product"): a category is the product alone, every gender together. */
        const BYG = cfg.byGender !== false;
        const ALLG = { id: 'all', code: 'ALL', name: 'ALL' };
        const dk = (gid, product, gender) => `${gid === PRIMARY ? '' : gid + ':'}${product.id}/${BYG ? gender.id : 'all'}`;
        const tree = (cfg.excelTree && excelTrees[cfg.excelTree]) || [];
        if (cfg.excelTree && !tree.length) log(`! ${TITLE}: Excel tree ${cfg.excelTree} not found; every row will read "not in Excel"`);

        /* ── tags of this category group, resolved by code → ID ───────────── */
        const groupTags = allTags.filter((t) => inGroup.has(gidOf(t))).map((t) => ({ ...t, r: resolveTag(t, index, al), ...(CARAT ? { weight: ctOf(t.carat) } : {}) }));
        const hidden = groupTags.filter((t) => t.r.status === 'hidden');
        const tags = groupTags.filter((t) => t.r.status !== 'hidden');
        const excel = excelIdKeys(tree, index, al);
        if (excel.unknown.length) log(`! ${TITLE}: ${excel.unknown.length} Excel row(s) have a code that is not in the SP master: ${excel.unknown.slice(0, 5).join(' | ')}`);

        /* ── divisions: configured ones, then any product × gender the stock or sales add ─ */
        const divisions = new Map();
        const need = (field, code) => {
            const row = index[field].byCode.get(String(code).trim().toUpperCase());
            if (!row) throw new Error(`divisions.json ${GROUP}: ${field} code "${code}" is not in the SP master`);
            return row;
        };
        /* Diamond (erpSlabs): a product's carat slabs from the ERP Weight / Carat Norm, joined by the SP master code
           of the ERP product's name (as the ERP page does); a product with none there takes defaultSlabs. */
        const erpSlabsOf = (() => {
            if (!cfg.erpSlabs || !diamondNorms) return () => null;
            const lists = masterCodeLists(masters).product, nk = (v) => String(v ?? '').replace(/^ +| +$/g, '').toUpperCase();
            /* erpCodes: an ERP product whose name has no SP master code, joined to the stock code it stands for
               (owner 2026-12-19: PANDENT 1 → PENDANT 1-1T, MANGALSUTAR → MANGALSUTRA-MC). Hidden ERP products
               are left out, as on the ERP page. */
            const extra = new Map(Object.entries(cfg.erpCodes ?? {}).map(([n, c]) => [nk(n), String(c).toUpperCase()]));
            const byCode = new Map();
            for (const [id, name, hiddenP] of diamondNorms.products) {
                if (hiddenP) continue;
                const code = lists.byName.get(nk(name)) || extra.get(nk(name)); if (!code) continue;
                const rows = diamondNorms.slabs.filter((x) => x[1] === id).sort((a, b) => Number(a[2]) - Number(b[2]));
                const sl = rows.map(([, , lo, hi]) => [Number(lo), Number(hi)]);
                if (!sl.length) continue;
                if (!isSlabList(sl)) { log(`! ${TITLE}: ERP slabs of ${name} are not in order; defaultSlabs used`); continue; }
                if (byCode.has(code)) { log(`! ${TITLE}: ERP products ${byCode.get(code).name} and ${name} both have code ${code}; ${byCode.get(code).name} kept`); continue; }
                byCode.set(code, { id, name, slabs: sl, slabIds: rows.map((x) => x[0]) });
            }
            return (product) => byCode.get(String(product.code ?? '').toUpperCase()) ?? null;
        })();
        /* erpNorms: the ERP's norm pcs per carat slab and showroom (stock_norm_values); a slab with no value is Not
           set. A showroom with no norms of its own takes the base showroom's, as for the other collections. */
        const erpNorm = (() => {
            if (!cfg.erpNorms || !diamondNorms) return null;
            const m = new Map(diamondNorms.values.map(([sid, b, n]) => [sid + '|' + String(b).toUpperCase(), Number(n)]));
            const own = new Set(diamondNorms.values.map(([, b]) => String(b).toUpperCase()));
            const from = new Map(BRANCHES.map((b) => [b, own.has(b) ? b : own.has(BASE.from) && mayBorrow(b) ? BASE.from : null]));
            for (const [b, src] of from) if (src && src !== b) borrow(GROUP, b);
            return (sid, b) => { const src = from.get(b); const v = src ? m.get(sid + '|' + src) : undefined; return Number.isFinite(v) ? v : null; };
        })();
        const addDivision = (product, gender, def, gid = PRIMARY) => {
            const key = dk(gid, product, gender);
            if (divisions.has(key)) throw new Error(`divisions.json ${GROUP} lists ${product.code} × ${gender.code} twice`);
            /* Slabs added in Edit norms (localSlabs.js) replace the divisions.json ones for this division. */
            const erp = def ? null : erpSlabsOf(product);
            const baseSlabs = def?.slabs ?? erp?.slabs ?? cfg.defaultSlabs;
            const divId = `${GROUP}:${gid === PRIMARY ? '' : 'c' + gid + '-'}p${product.id}${BYG ? '-g' + gender.id : ''}`;
            const own = localSlabs?.[divId]?.slabs;
            if (own && !isSlabList(own)) log(`! ${TITLE}: local-slabs.json for ${product.code} × ${gender.code} is not a list of slabs in order; divisions.json slabs used`);
            const front = gid === PRIMARY ? '' : `${index.group.byId.get(gid)?.name ?? 'GROUP ' + gid} · `;
            divisions.set(key, { key, divId, gid, product, gender, erp: own && isSlabList(own) ? null : erp, auto: !def,
                name: def?.label ?? `${front}${product.name}${BYG ? ' ' + gender.name : ''}${cfg.autoLabel === false ? '' : ' · auto'}`,
                slabDefs: own && isSlabList(own) ? own : baseSlabs, baseSlabs, turn: def?.turn ?? cfg.defaultTurn ?? null, rows: new Map(), tags: [] });
        };
        for (const def of cfg.divisions) addDivision(need('product', def.product), need('gender', def.gender), def);
        /* Sales of this group, resolved by code like the stock. A product × gender or MFG × design
           that only sold this year (none in stock now) still gets its division / row. */
        const groupSales = allSales.filter((s) => inGroup.has(String(s.groupId))).map((s) => {
            const c = CARAT ? ctOf(s.carat) : null;
            return { ...s, r: resolveTag(s, index, al), ...(CARAT ? { absWeight: c === null ? null : Math.abs(c), weight: c === null ? null : round3(Math.sign(s.qty || 1) * Math.abs(c)) } : {}) };
        });
        const sales = groupSales.filter((s) => s.r.status !== 'hidden');
        const autoPairs = new Map();
        for (const t of [...tags, ...sales]) {
            const { product, gender } = t.r.eff;
            if (product && gender && !divisions.has(dk(gidOf(t), product, gender))) autoPairs.set(dk(gidOf(t), product, gender), [product, BYG ? gender : ALLG, gidOf(t)]);
        }
        for (const [product, gender, gid] of [...autoPairs.values()].sort((a, b) => (a[2] === b[2] ? 0 : a[2] === PRIMARY ? -1 : b[2] === PRIMARY ? 1 : a[2].localeCompare(b[2])) || (a[0].name + a[1].name).localeCompare(b[0].name + b[1].name))) addDivision(product, gender, null, gid);

        /* Rows: the Excel's MFG × design pairs for the division (in Excel order), then
           every other pair the stock or sales have. A row is one MFG ID × design ID. */
        const addRow = (div, mfg, design, inExcel) => {
            const key = `${mfg.id}/${design.id}`;
            if (!div.rows.has(key)) div.rows.set(key, { key, mfg, design, inExcel, tags: [] });
            return div.rows.get(key);
        };
        for (const row of tree) {
            const r = resolveTag(row, index, al);
            const div = r.status === 'ok' ? divisions.get(dk(PRIMARY, r.eff.product, r.eff.gender)) : null;
            if (div) addRow(div, r.eff.mfg, r.eff.design, true);
        }
        const noDivision = [];
        for (const t of tags) {
            const { product, gender, mfg, design } = t.r.eff;
            const div = product && gender ? divisions.get(dk(gidOf(t), product, gender)) : null;
            t.div = div ?? null;
            t.row = null;
            if (!div) { noDivision.push(t); continue; }
            div.tags.push(t);
            if (mfg && design) { t.row = addRow(div, mfg, design, excel.keys.has(idKey(t.r.eff))); t.row.tags.push(t); }
        }
        for (const s of sales) {
            const { product, gender, mfg, design } = s.r.eff;
            s.div = product && gender ? divisions.get(dk(String(s.groupId), product, gender)) ?? null : null;
            s.row = s.div && mfg && design ? addRow(s.div, mfg, design, excel.keys.has(idKey(s.r.eff))) : null;
        }
        /* Norms per showroom (config/norms.json, from the owner's norms sheet). Each row carries the
           NAME-CODE of the coded Excel tree and is joined like a stock tag: code → master ID → its
           division and MFG × design row. */
        const normEntries = [], normLost = [];
        const sheet = norms?.collections?.[GROUP] ?? {};
        const sheetOf = Object.keys(sheet).map((b) => [b, sheet[b]]);
        for (const b of BRANCHES) if (!sheet[b] && sheet[BASE.from] && mayBorrow(b)) { sheetOf.push([b, sheet[BASE.from]]); borrow(GROUP, b); }
        for (const [branch, rows] of sheetOf) {
            for (const n of rows) {
                const r = resolveTag(n, index, al);
                const div = r.status === 'ok' ? divisions.get(dk(PRIMARY, r.eff.product, r.eff.gender)) : null;
                if (!div || !r.eff.mfg || !r.eff.design) { normLost.push(`${branch} row ${n.sheetRow}`); continue; }
                normEntries.push({ branch: String(branch).toUpperCase(), div, row: addRow(div, r.eff.mfg, r.eff.design, excel.keys.has(idKey(r.eff))), pcs: n.pcs });
            }
        }
        if (normLost.length) log(`! ${TITLE}: ${normLost.length} norm row(s) have no division by code: ${normLost.slice(0, 5).join(' | ')}`);
        for (const div of divisions.values()) {
            const rows = [...div.rows.values()];
            const stockOnly = rows.filter((r) => !r.inExcel).sort((a, b) => a.mfg.name.localeCompare(b.mfg.name) || b.tags.length - a.tags.length);
            div.rowList = [...rows.filter((r) => r.inExcel), ...stockOnly];
            div.rowList.forEach((r, i) => { r.index = i; });
            div.mapped = div.tags.filter((t) => t.row);
            div.unknown = div.tags.filter((t) => !t.row);
            div.id = div.divId;
            const inBase = new Set(div.baseSlabs.map(([f, t]) => f + '|' + t));
            div.slabs = div.slabDefs.map(([from, to]) => ({ range: `${from}–${to} ${UNIT}`, from, to, normPcs: null, sourceStatus: 'Not set',
                ...(inBase.has(from + '|' + to) ? {} : { addedLocally: true }) }));
        }
        /* ERP norms (erpNorms): per showroom × carat slab, on the category; the ERP has no MFG × design split,
           so the rows stay Not set and the category's slab norms are the ERP's. */
        if (erpNorm) for (const div of divisions.values()) {
            if (!div.erp) continue;
            /* The ERP's diamond norms are for its Diamond Jewellery stock (group 2); another group (STUDED SOLITARE)
               keeps the product's ERP slabs, its norms Not set. */
            if (div.gid !== PRIMARY) continue;
            div.erpSlabNorms = Object.fromEntries(BRANCHES.map((b) => [b, div.erp.slabIds.map((sid) => erpNorm(sid, b))]));
        }
        /* The sheet's pieces per [from, to) g go into the division slab that holds that range; a slab
           with no number from the sheet stays Not set. Showrooms without a tab stay Not set. */
        let normOutside = 0;
        for (const e of normEntries) {
            const { div } = e;
            div.branchNorms ??= {};
            const grid = div.branchNorms[e.branch] ??= div.rowList.map(() => div.slabs.map(() => null));
            for (const [from, to, pcs] of e.pcs) {
                const k = div.slabs.findIndex((s) => from >= s.from && to <= s.to);
                if (k < 0) { normOutside += pcs; continue; }
                grid[e.row.index][k] = (grid[e.row.index][k] ?? 0) + pcs;
            }
        }
        if (normOutside) log(`! ${TITLE}: ${normOutside} norm pcs sit in a sheet slab that no division slab holds`);
        const sumKnown = (a) => { const k = a.filter((v) => typeof v === 'number'); return k.length ? k.reduce((x, y) => x + y, 0) : null; };
        const branchNormsOf = (div) => (div.erpSlabNorms ? Object.fromEntries(Object.entries(div.erpSlabNorms).map(([b, slabs]) => [b,
            { rows: div.rowList.map(() => div.slabs.map(() => null)), slabs, normPcs: sumKnown(slabs) }]))
            : div.branchNorms && Object.fromEntries(Object.entries(div.branchNorms).map(([b, grid]) => {
            const slabs = div.slabs.map((_, k) => sumKnown(grid.map((row) => row[k])));
            return [b, { rows: grid, slabs, normPcs: sumKnown(slabs) }];
        })));
        if (normEntries.length) log(`  norms: ${normEntries.length} sheet rows into ${[...divisions.values()].filter((d) => d.branchNorms).length} divisions`);
        /* A division with neither Excel rows nor stock is dropped. */
        const live = [...divisions.values()].filter((d) => d.rowList.length || d.tags.length);
        const rowDesign = (r) => `${label(r.design)}${r.inExcel || !cfg.excelTree ? '' : ' · not in Excel'}`;
        const mfgsOf = (div) => [...new Map(div.rowList.map((r) => [r.mfg.id, r.mfg])).values()];
        const grandW = sumW(tags);

        /* Sheet — norm sheet in the merch layout, norms empty. Each division is one block. */
        const SHEET_NORMS = `${TITLE} · norms (new codes)`;
        const normRows = [[`${UP} — NORM ALLOCATION BY WEIGHT SLAB × DESIGN`],
            ['Rows are the MFG × design pairs in stock and in NEW CATEGORY UPDATE, by master code. Norms are not set yet.'], []];
        for (const div of live) {
            const ranges = div.slabs.map((s) => s.range);
            const empty = ranges.map(() => 'Not set');
            div.blockStart = normRows.length + 1;                       // 1-based row numbers
            normRows.push([`${cfg.blockPrefix} — ${div.name}`], ['PRODUCT', 'SEGMENT', 'mfgr', 'design', ...ranges, 'TOTAL PCS', 'NORM g']);
            div.headerRow = normRows.length;
            /* The SOURCE line is how the merch site finds a category's block on a PJWS sheet. */
            normRows.push([label(div.product), label(div.gender), 'SOURCE', div.name, ...empty, 'Not set', 'NOT SET']);
            div.rowList.forEach((r) => normRows.push([null, null, label(r.mfg), rowDesign(r), ...empty, 'Not set', 'NOT SET']));
            normRows.push([`${div.name} TOTAL`, null, null, null, ...empty, 'Not set', 'NOT SET']);
            div.blockEnd = normRows.length;
            normRows.push([]);
        }
        const normSheet = { name: SHEET_NORMS, sourceName: 'norms (new codes)', sourceWorkbookUrl: null,
            rows: normRows, rowCount: normRows.length, columnCount: Math.max(...normRows.map((r) => r.length)) };

        const categories = live.map((div) => ({
            id: div.id,
            name: div.name,
            /* The SP master product (owner 2026-12-19: Gold Plain shows one card per product, its gender
               categories inside). */
            productId: String(div.product.id),
            productName: div.product.name,
            genderName: BYG ? div.gender.name : null,
            slabs: div.slabs.map((s) => ({ ...s, sourceRow: div.headerRow })),
            sourceRow: div.blockStart,
            sourceSheet: SHEET_NORMS,
            sourceSheetOriginal: 'norms (new codes)',
            sourceTitle: `${label(div.product)} (id ${div.product.id}) · ${label(div.gender)} (id ${div.gender.id})`,
            sourceHeaderRow: div.headerRow,
            sourceRowIndices: Array.from({ length: div.blockEnd - div.blockStart + 1 }, (_, i) => div.blockStart + i),
            normWeight: null,
            sourceNormTotal: null,
            designRows: div.rowList.map((r, i) => ({
                manufacturer: label(r.mfg), design: rowDesign(r), norms: div.slabs.map(() => null),
                normTotal: null, normWeight: null, sourceRow: div.headerRow + 2 + i,
            })),
            normPcs: null,
            hasUnsetNorms: true,
            /* Per showroom (comparison.js, patched by local-patch.mjs, reads this): rows × slabs, slab sums, total. */
            ...(div.branchNorms || div.erpSlabNorms ? { branchNorms: branchNormsOf(div) } : {}),
        }));

        /* Sheet — weight summary: category → MFG → design. */
        const sumRows = [[`${UP} WEIGHT · CATEGORY → MFG → DESIGN`],
            [`JewelDB stock ${STOCK_DATE} · 8 showrooms + KHO head office · net g (NW) · mapped by code → master ID`], [],
            ['CATEGORY', 'MFG TYPE', 'DESIGN', 'PCS', 'NET g', '% OF CATEGORY g', `% OF ALL ${UP} g`, 'IN EXCEL']];
        for (const div of live) {
            const catW = sumW(div.mapped);
            sumRows.push([div.name, 'ALL', 'ALL', div.mapped.length, catW, '100%', pct(catW, grandW), null]);
            for (const mfg of mfgsOf(div)) {
                const rows = div.rowList.filter((r) => r.mfg.id === mfg.id);
                const inMfg = rows.flatMap((r) => r.tags);
                sumRows.push([null, label(mfg), 'ALL', inMfg.length, sumW(inMfg), pct(sumW(inMfg), catW), pct(sumW(inMfg), grandW), null]);
                for (const r of rows) sumRows.push([null, null, label(r.design), r.tags.length, sumW(r.tags), pct(sumW(r.tags), catW), pct(sumW(r.tags), grandW), yesNo(r)]);
            }
            if (div.unknown.length) sumRows.push([null, 'CODE NOT IN MASTER', null, div.unknown.length, sumW(div.unknown), '—', pct(sumW(div.unknown), grandW), null]);
            sumRows.push([]);
        }
        if (noDivision.length) sumRows.push(['CODE NOT IN MASTER · product / gender', null, null, noDivision.length, sumW(noDivision), '—', pct(sumW(noDivision), grandW), null], []);
        sumRows.push([`ALL ${UP}`, null, null, tags.length, grandW, '—', '100%', null]);
        const sumSheet = { name: `${TITLE} · weight summary`, sourceName: 'weight summary', sourceWorkbookUrl: null,
            rows: sumRows, rowCount: sumRows.length, columnCount: 8 };

        /* Sheet — by showroom: one column per showroom (+ KHO), net g then pieces. */
        const byLoc = (list) => LOCS.map((b) => list.filter((t) => t.branch === b));
        const showRows = [[`${UP} BY SHOWROOM · CATEGORY → MFG → DESIGN`], ['Net g (NW) per showroom, then pieces per showroom. KHO = head office.'], []];
        for (const [title, measure] of [['NET g', sumW], ['PCS', (l) => l.length]]) {
            showRows.push([`${title} BY SHOWROOM`], ['CATEGORY', 'MFG TYPE', 'DESIGN', ...LOCS, 'TOTAL', 'IN EXCEL']);
            const line = (a, b, c, list, flag = null) => showRows.push([a, b, c, ...byLoc(list).map(measure), measure(list.filter((t) => LOCS.includes(t.branch))), flag]);
            for (const div of live) {
                line(div.name, 'ALL', 'ALL', div.mapped);
                for (const mfg of mfgsOf(div)) {
                    const rows = div.rowList.filter((r) => r.mfg.id === mfg.id);
                    line(null, label(mfg), 'ALL', rows.flatMap((r) => r.tags));
                    for (const r of rows) line(null, null, label(r.design), r.tags, yesNo(r));
                }
                if (div.unknown.length) line(null, 'CODE NOT IN MASTER', null, div.unknown);
            }
            if (noDivision.length) line('CODE NOT IN MASTER · product / gender', null, null, noDivision);
            line(`ALL ${UP}`, null, null, tags);
            showRows.push([]);
        }
        const showSheet = { name: `${TITLE} · by showroom`, sourceName: 'by showroom', sourceWorkbookUrl: null,
            rows: showRows, rowCount: showRows.length, columnCount: 5 + LOCS.length };

        /* Sheet — the mapping: every distinct stock value combination and the IDs it went to. */
        const mapHeader = ['STOCK PRODUCT', 'STOCK GENDER', 'STOCK MFG', 'STOCK DESIGN',
            '→ PRODUCT (id · code · name)', '→ GENDER (id · code · name)', '→ MFG TYPE (id · code · name)', '→ DESIGN (id · code · name)',
            'PCS', 'NET g', 'IN EXCEL', 'NOTE'];
        const noteOf = (t) => [...t.r.notes,
            ...t.r.unknown.map((f) => `${f} code ${t.r.codes[f]} is not in the SP master`),
            ...t.r.inactive.map((f) => `${f} ${t.r.src[f].code} is inactive in the master`)].join(' · ');
        const mapSection = (title, list) => {
            const groups = new Map();
            for (const t of list) {
                const key = [t.product, t.gender, t.mfg, t.design].join('\u0000');
                const g = groups.get(key) || { t, pcs: 0, nw: 0 };
                g.pcs += 1; g.nw += t.weight ?? 0;
                groups.set(key, g);
            }
            const order = (g) => (g.t.row ? g.t.row.index : 1e9);
            const sorted = [...groups.values()].sort((a, b) => order(a) - order(b) || b.pcs - a.pcs);
            return [[title], mapHeader,
                ...sorted.map(({ t, pcs, nw }) => [t.product, t.gender, t.mfg, t.design,
                    idLabel(t.r.eff.product), idLabel(t.r.eff.gender), idLabel(t.r.eff.mfg), idLabel(t.r.eff.design),
                    pcs, round3(nw), t.row ? yesNo(t.row) : '—', noteOf(t)]),
                ['TOTAL', null, null, null, null, null, null, null, list.length, sumW(list), null, null], []];
        };
        const aliasLine = ['Joins (aliases.json)',
            ...[...al.product].map(([a, b]) => `product ${a} → ${b}`),
            ...[...aliases.design].map(([a, b]) => `design ${a} → ${b}`),
            ...[...al.genderByProduct].map(([a, b]) => `product ${a} → gender ${b}`),
            ...(aliases.rows ?? []).map((r) => `row ${r.product}/${r.mfg}/${r.design} → ${r.to.mfg ?? r.mfg}/${r.to.design ?? r.design}`)];
        const mapRows = [[`${UP} MAPPING · by code → master ID`],
            ['Source', 'dbo.SP_GET_PRODUCT_MAPPING_MASTERS (ID · CODE · NAME)', `JewelDB stock ${STOCK_DATE}`, 'code = text after the last "-"', 'names shown are the master\'s'],
            aliasLine, [],
            ...live.flatMap((div) => (div.tags.length ? mapSection(`${div.name} · ${label(div.product)} × ${label(div.gender)}`, div.tags) : [])),
            ...(noDivision.length ? mapSection('CODE NOT IN MASTER · product / gender', noDivision) : [])];
        const mapSheet = { name: `${TITLE} · mapping`, sourceName: 'mapping', sourceWorkbookUrl: null,
            rows: mapRows, rowCount: mapRows.length, columnCount: mapHeader.length };

        const sheets = [sumSheet, showSheet, normSheet, mapSheet];
        const slabCount = categories.reduce((n, c) => n + c.slabs.length, 0);
        const imported = {
            group: {
                weightUnitLabel: UNIT, weightLabel: UNIT === 'ct' ? 'Norm carats' : 'Norm grams', sourceWorkbookUrl: null, sourceActualsApplied: false,
                ...(siteGroups[GROUP] ?? { id: GROUP, name: TITLE, weightUnit: 'g' }),
                sourceWorkbookName: 'SP_GET_PRODUCT_MAPPING_MASTERS + JewelDB stock',
                sourceSha256: taxonomySha,
                sourceSheets: sheets.map((s) => s.name),
                sourceOriginalSheets: sheets.map((s) => s.sourceName),
                sourceSlabSheet: SHEET_NORMS,
                snapshotLabel: `${TITLE} (master codes)`,
                sourceNormWeightMeaning: 'Norms are not set yet; they are entered slab by slab in Edit norms.',
                categories,
            },
            sheets,
            sourceStock: { stockRecords: tags.length, appliedAsActuals: true,
                reason: `Actuals are the JewelDB ${TITLE} tags of ${STOCK_DATE}, mapped by code to the SP master IDs.` },
            audit: { categoryCount: categories.length, slabCount, knownSlabCount: 0, unsetSlabCount: slabCount, zeroSlabCount: 0,
                partiallyConfiguredCategoryCount: 0, whollyUnsetCategoryCount: categories.length, normPcs: 0, normWeight: 0,
                designMatrixCount: categories.length, designRows: categories.reduce((n, c) => n + c.designRows.length, 0),
                allocationCategoryCount: categories.length, categoriesWithoutAllocation: [], conflicts: [] },
        };

        /* ── stock records ───────────────────────────────────────────────── */
        const records = new Map(), pending = new Map();
        /* Transfer suggestions (owner 2026-12-16): per norm cell (category × MFG × design × weight slab),
           each showroom's pieces against its own norm, as on the Norms view. Only cells where one
           showroom is above its norm and another below it are kept; only the pieces above the norm
           may move, so no showroom goes under its norm. The pairing (same zone first, or anywhere) is
           made on the page. A showroom with no norm on the cell (Not set) takes no part. The pieces
           offered are the extra showroom's tags of that cell still in stock (not net sold). */
        const stillIn = (t) => !((netSold.get(String(t.tag)) ?? 0) > 0);
        const cellTags = new Map();
        for (const t of tags) {
            if (!BRANCHES.includes(t.branch) || !t.div || !t.row) continue;
            const k = slabOf(t.div.slabs, t.weight);
            if (k === null) continue;
            const key = `${t.div.id}|${t.row.index}|${k}|${t.branch}`;
            if (!cellTags.has(key)) cellTags.set(key, []);
            cellTags.get(key).push(t);
        }
        /* Order list (owner 2026-12-16): each cell's net pieces sold per showroom in the last 30 days, and
           its vendors by net pieces sold in the last 90 days (vendor names are the sales report's own). */
        const dayMinus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);
        const d30 = dayMinus(STOCK_DATE, 29), d90 = dayMinus(STOCK_DATE, 89);
        const cellSales = new Map();
        for (const s of sales) {
            if (!s.div || !s.row || !s.date || s.date < d90 || s.date > STOCK_DATE) continue;
            const k = slabOf(s.div.slabs, s.absWeight);
            if (k === null) continue;
            const key = `${s.div.id}|${s.row.index}|${k}`;
            const c = cellSales.get(key) ?? cellSales.set(key, { b30: {}, v90: new Map() }).get(key);
            if (s.date >= d30) c.b30[s.branch] = (c.b30[s.branch] ?? 0) + s.qty;
            const v = String(s.vendor ?? '').trim().toUpperCase() || 'UNKNOWN';
            c.v90.set(v, (c.v90.get(v) ?? 0) + s.qty);
        }
        const transferCells = [];
        let shortPcs = 0, overPcs = 0;
        for (const div of live) {
            if (!div.branchNorms) continue;
            div.rowList.forEach((row, ri) => div.slabs.forEach((slab, si) => {
                const per = BRANCHES.map((b) => {
                    const norm = div.branchNorms[b]?.[ri]?.[si] ?? null, list = cellTags.get(`${div.id}|${ri}|${si}|${b}`) ?? [];
                    return { b, norm, list };
                }).filter((x) => typeof x.norm === 'number');
                for (const x of per) { if (x.list.length < x.norm) shortPcs += x.norm - x.list.length; else overPcs += x.list.length - x.norm; }
                const over = per.filter((x) => x.list.length > x.norm);
                if (!per.some((x) => x.list.length < x.norm)) return;   // every short cell: Transfer pairs those with extra, Order list buys the rest
                const cs = cellSales.get(`${div.id}|${ri}|${si}`);
                transferCells.push({ category: div.name, mfg: label(row.mfg), design: label(row.design), slab: slab.range ?? `${slab.from}–${slab.to} g`,
                    branches: per.map((x) => [x.b, x.norm, x.list.length]),
                    sold30: cs ? Object.fromEntries(Object.entries(cs.b30).filter(([, n]) => n)) : {},
                    vendors90: cs ? [...cs.v90].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3) : [],
                    pieces: Object.fromEntries(over.map((x) => [x.b, x.list.filter(stillIn).sort((p, q) => (p.weight ?? 0) - (q.weight ?? 0))
                        .map((t) => [String(t.tag), t.weight, t.product, t.size])])) });
            }));
        }

        const totals = blank(), hoTotals = blank();
        const skipped = [];
        for (const t of tags) {
            if (!LOCS.includes(t.branch)) { skipped.push(`${t.branch}:${t.tag}`); continue; }
            const tot = t.branch === HEAD_OFFICE ? hoTotals : totals;
            tot.sourcePcs += 1; tot.sourceWeight += t.weight ?? 0;

            const div = t.div;
            const slabIndex = div ? slabOf(div.slabs, t.weight) : null;
            let rowIndex = div && t.row ? t.row.index : null;
            const reason = !div ? 'category' : slabIndex === null ? 'slab' : rowIndex === null ? 'classification' : null;
            if (reason === 'slab') rowIndex = null;      // the merch site files slab-pending tags outside design rows

            if (div) {
                tot.categoryMappedPcs += 1; tot.categoryMappedWeight += t.weight ?? 0;
                const key = [t.branch, div.id, slabIndex, rowIndex].join('|');
                const rec = records.get(key) || { collectionId: GROUP, categoryId: div.id, categoryName: div.name, branchId: t.branch,
                    slabIndex, rowIndex, pcs: 0, weight: 0 };
                rec.pcs += 1; rec.weight = round3(rec.weight + (t.weight ?? 0));
                records.set(key, rec);
            }
            if (reason) {
                tot.pendingPcs += 1; tot.pendingWeight += t.weight ?? 0;
                tot[`${reason}PendingPcs`] += 1;
                const key = [t.branch, div?.id ?? '', slabIndex, reason, t.mfg, t.design, t.product].join('|');
                const p = pending.get(key) || { collectionId: GROUP, categoryId: div?.id ?? null, categoryName: div?.name ?? null,
                    sourceCategory: t.product, branchId: t.branch, slabIndex, rowIndex: null, reason, mfgType: t.mfg, design: t.design,
                    pcs: 0, weight: 0, tagIds: [] };
                p.pcs += 1; p.weight = round3(p.weight + (t.weight ?? 0)); p.tagIds.push(t.tag);
                pending.set(key, p);
            }
        }
        for (const tot of [totals, hoTotals]) for (const k of Object.keys(tot)) if (/Weight$/.test(k)) tot[k] = round3(tot[k]);

        /* ── sales for stock turn: per showroom × row × slab, signed pcs and net g ── */
        const saleCells = new Map();
        const cover = { soldPcs: 0, usedPcs: 0, notTracedPcs: 0, noCodePcs: 0, noSlabPcs: 0, otherLocationPcs: 0 };
        const months = new Map();
        const month = (s) => { const m = s.date.slice(0, 7); if (!months.has(m)) months.set(m, { month: m, soldPcs: 0, usedPcs: 0 }); return months.get(m); };
        /* Coverage: what the sales report files under this collection, against what reached a cell. */
        for (const s of allSales) if (s.main === (cfg.salesMain ?? GROUP)) { cover.soldPcs += s.qty; month(s).soldPcs += s.qty; if (!s.traced) cover.notTracedPcs += s.qty; }
        for (const s of groupSales) if (s.r.status === 'hidden') cover.noCodePcs += s.qty;
        for (const s of sales) {
            if (!LOCS.includes(s.branch)) { cover.otherLocationPcs += s.qty; continue; }
            const slabIndex = s.div ? slabOf(s.div.slabs, s.absWeight) : null;
            if (!s.div || slabIndex === null) { cover.noSlabPcs += s.qty; continue; }
            const rowIndex = s.row ? s.row.index : null;
            const key = [s.div.id, s.branch, rowIndex, slabIndex].join('|');
            const cell = saleCells.get(key) || { categoryId: s.div.id, branch: s.branch, rowIndex, slabIndex, pcs: 0, weight: 0 };
            cell.pcs += s.qty; cell.weight = round3(cell.weight + (s.weight ?? 0));
            saleCells.set(key, cell);
            cover.usedPcs += s.qty; month(s).usedPcs += s.qty;
        }
        const turn = {
            coverage: cover,
            months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
            categories: Object.fromEntries(live.map((div) => [div.id, {
                turn: div.turn,
                cells: [...saleCells.values()].filter((c) => c.categoryId === div.id).map((c) => [c.branch, c.rowIndex, c.slabIndex, c.pcs, c.weight]),
            }])),
        };

        /* ── log ─────────────────────────────────────────────────────────── */
        const notExcel = tags.filter((t) => t.row && !t.row.inExcel);
        const unknownPcs = noDivision.length + live.reduce((n, d) => n + d.unknown.length, 0);
        log(`\n✓ ${TITLE} · ${groupRow.name} (group id ${groupRow.id}) · stock ${STOCK_DATE}: ${groupTags.length} tags → shown ${tags.length}, hidden (no code) ${hidden.length}`);
        if (hidden.length) log(`  hidden by showroom: ${count(hidden, (t) => t.branch).map(([b, n]) => `${b} ${n}`).join(', ')}`);
        log(`  ${categories.length} categories (${live.filter((d) => d.auto).length} auto), ${imported.audit.designRows} rows, ${slabCount} slabs`);
        for (const div of live) {
            const out = div.mapped.filter((t) => !t.row.inExcel);
            const slabPending = div.tags.filter((t) => LOCS.includes(t.branch) && slabOf(div.slabs, t.weight) === null).length;
            log(`  ${div.name.padEnd(34)} ${String(div.mapped.length).padStart(5)} pcs ${sumW(div.mapped).toFixed(3).padStart(11)} g   rows ${String(div.rowList.length).padStart(3)}   not in Excel ${String(out.length).padStart(4)}   outside slabs ${String(slabPending).padStart(4)}`);
        }
        log(`  in Excel ${tags.length - notExcel.length - unknownPcs} pcs · not in Excel ${notExcel.length} pcs (${sumW(notExcel)} g) · code not in master ${unknownPcs} pcs`);
        log(`  showrooms ${totals.sourcePcs} pcs ${totals.sourceWeight} g · head office ${hoTotals.sourcePcs} pcs · pending: ${totals.slabPendingPcs + hoTotals.slabPendingPcs} slab, ${totals.classificationPendingPcs + hoTotals.classificationPendingPcs} code, ${totals.categoryPendingPcs + hoTotals.categoryPendingPcs} category${skipped.length ? ` · skipped ${skipped.length} tag(s) at other locations (${skipped.join(', ')})` : ''}`);
        if (salesRaw) log(`  sales ${salesRaw.from} → ${salesRaw.to}: ${cover.soldPcs} pcs sold (sales report) · in cells ${cover.usedPcs} · tag not in stock history ${cover.notTracedPcs} · no code ${cover.noCodePcs} · outside slabs ${cover.noSlabPcs} · other locations ${cover.otherLocationPcs}`);

        /* The page's Stock photos and Sold views: one line per tag that has its codes (a tag without
           them is left out, as everywhere here), with the tag's own text and its merch category.
           Sold also lists the pieces whose last stock row has no code (sold before the re-coding;
           owner 2026-12-16), under the category "No code", with the tag's own text, and the pieces
           never seen in a stock snapshot (the stock backend changed; no name known), by the sales
           report's own main category, under "No name". */
        const noCodeSold = groupSales.filter((s) => s.r.status === 'hidden');
        /* Stock photos show only what is still in stock: a tag whose sales in the year net to sold
           (sold, not returned) is left out. The snapshot is taken in the morning, so a piece sold on
           the stock date is still in it. Tags without a code are shown too (owner 2026-12-16), under
           "No code", with the tag's own text. */
        const inStock = (t) => !((netSold.get(String(t.tag)) ?? 0) > 0);
        const noNameSold = allSales.filter((s) => !s.traced && String(s.main ?? '').trim().toLowerCase() === (cfg.salesMain ?? GROUP));
        const catalog = {
            stock: [...tags.filter(inStock).map((t) => ({ tag: t.tag, branch: t.branch, category: t.div?.name ?? '', product: t.product, mfg: t.mfg, design: t.design, size: t.size, nw: t.weight, coded: 1, vendor: t.vendor })),
                ...hidden.filter(inStock).map((t) => ({ tag: t.tag, branch: t.branch, category: 'No code', product: t.product, mfg: t.mfg, design: t.design, size: t.size, nw: t.weight, coded: 0, vendor: t.vendor }))],
            sold: [...sales.map((s) => ({ date: s.date, tag: s.tag, branch: s.branch, qty: s.qty, nw: s.weight, category: s.div?.name ?? '', product: s.product, mfg: s.mfg, design: s.design, size: s.size ?? '', coded: 1, vendor: s.vendor ?? '' })),
                ...noCodeSold.map((s) => ({ date: s.date, tag: s.tag, branch: s.branch, qty: s.qty, nw: s.weight, category: 'No code', product: s.product, mfg: s.mfg, design: s.design, size: s.size ?? '', coded: 0, vendor: s.vendor ?? '' })),
                ...noNameSold.map((s) => ({ date: s.date, tag: s.tag, branch: s.branch, qty: s.qty, nw: s.weight, category: 'No name', product: '', mfg: '', design: '', size: '', coded: 2, vendor: s.vendor ?? '' }))],
        };
        return { id: GROUP, title: TITLE, imported, records: [...records.values()], pending: [...pending.values()], totals, hoTotals,
            shown: tags.length, hidden: hidden.length, turn, catalog, transfer: { cells: transferCells, shortPcs, overPcs },
            /* normsOnly (Diamond): only the Norms view; Stock photos / What is sold keep the photoOnly lines and Transfer /
               Order list the ERP-norm diamond cells (diamondTransfer), as before. */
            normsOnly: !!cfg.normsOnly };
    };

    const built = config.collections.map(buildCollection);

    /* Photo-only collections (config photoOnly, e.g. Diamond): only the Stock photos and What is sold
       lines, with the same rules as above (in stock = not net sold; No code; No name). No norms, no
       divisions: a coded tag's category is its product × gender master names, found by code → ID
       (gender NA left out). A code not in the SP master reads "Code not in master". */
    const photoOnly = (config.photoOnly ?? []).map((cfg) => {
        const ids = new Set(cfg.groupIds.map(String));
        for (const id of ids) if (!index.group.byId.get(id)) throw new Error(`divisions.json photoOnly ${cfg.id}: groupId ${id} is not in the Category Group master`);
        const categoryOf = (r) => (r.status === 'hidden' ? 'No code' : r.status !== 'ok' ? 'Code not in master'
            : [r.eff.product.name, r.eff.gender.name].filter((n) => n && String(n).trim().toUpperCase() !== 'NA').join(' '));
        const codedOf = (r) => (r.status === 'hidden' ? 0 : 1);
        const inStock = (t) => !((netSold.get(String(t.tag)) ?? 0) > 0);
        const stockLines = allTags.filter((t) => ids.has(String(t.groupId)) && inStock(t)).map((t) => {
            const r = resolveTag(t, index, aliases);
            return { tag: t.tag, branch: t.branch, category: categoryOf(r), product: t.product, mfg: t.mfg, design: t.design, size: t.size, nw: t.weight, coded: codedOf(r), vendor: t.vendor };
        });
        const soldLines = allSales.filter((s) => (s.traced ? ids.has(String(s.groupId)) : String(s.main ?? '').trim().toLowerCase() === cfg.salesMain)).map((s) => {
            if (!s.traced) return { date: s.date, tag: s.tag, branch: s.branch, qty: s.qty, nw: s.weight, category: 'No name', product: '', mfg: '', design: '', size: '', coded: 2, vendor: s.vendor ?? '' };
            const r = resolveTag(s, index, aliases);
            return { date: s.date, tag: s.tag, branch: s.branch, qty: s.qty, nw: s.weight, category: categoryOf(r), product: s.product, mfg: s.mfg, design: s.design, size: s.size ?? '', coded: codedOf(r), vendor: s.vendor ?? '' };
        });
        const n = (list, c) => list.filter((x) => x.coded === c).length;
        log(`\n✓ ${cfg.title} (photos only, groups ${[...ids].join(', ')}): stock ${stockLines.length} (no code ${n(stockLines, 0)}) · sold lines ${soldLines.length} (no code ${n(soldLines, 0)}, no name ${n(soldLines, 2)})`);
        return { id: cfg.id, title: cfg.title, catalog: { stock: stockLines, sold: soldLines } };
    });

    /* Diamond in Transfer and Order list (owner 2026-12-16: "order list mai b dimond daal do"). Norms: the
       ERP Weight / Carat Norm's diamond products (shown ones), norm pcs per carat slab and showroom. A norm
       product joins the stock by its SP master code (its name in the master → code, as on the ERP page);
       a tag by the code after the last "-" of its product. Slab: min ≤ ct < max, the top slab takes its max
       (the ERP's rule). A cell is product × carat slab; the same Transfer pairing and Order list apply.
       Sold 30 / vendors 90: diamond sales, traced to the tag's product code, slab by the sale's diamond ct. */
    const diamondTransfer = (() => {
        const cfg = (config.photoOnly ?? []).find((c) => c.salesMain === 'diamond-jewellery');
        if (!diamondNorms || !cfg) return null;
        const ids = new Set(cfg.groupIds.map(String)), lists = masterCodeLists(masters).product;
        const key = (v) => String(v ?? '').replace(/^ +| +$/g, '').toUpperCase();
        const codeOfText = (v) => { const m = /-([^-]*)$/.exec(String(v ?? '').trim()); const c = m ? key(m[1]) : ''; return c && lists.codes.has(c) ? c : ''; };
        const ct = (v) => { const n = Number(String(v ?? '').trim()); return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null; };
        const products = diamondNorms.products.filter(([, , hidden]) => !hidden).map(([id, name]) => ({ id, name, code: lists.byName.get(key(name)) || '' })).filter((p) => p.code);
        const slabsOf = new Map();
        for (const [id, pid, lo, hi] of diamondNorms.slabs) (slabsOf.get(pid) || slabsOf.set(pid, []).get(pid)).push({ id, lo, hi });
        const norm = new Map(diamondNorms.values.map(([sid, b, n]) => [sid + '|' + b, Number(n)]));
        const ownNorms = new Set(diamondNorms.values.map(([, b]) => b));
        for (const b of BRANCHES) if (!ownNorms.has(b) && ownNorms.has(BASE.from) && mayBorrow(b)) {
            for (const [sid, from, n] of diamondNorms.values) if (from === BASE.from) norm.set(sid + '|' + b, Number(n));
            borrow('diamond', b);
        }
        const slabAt = (slabs, w) => {
            if (w === null) return -1;
            const top = Math.max(...slabs.map((s) => s.hi));
            return slabs.findIndex((s) => w >= s.lo && (w < s.hi || (s.hi === top && w === top)));
        };
        const fmt = (n) => String(Math.round(n * 1000) / 1000);
        const stillIn = (t) => !((netSold.get(String(t.tag)) ?? 0) > 0);
        const tagsBy = new Map();
        for (const t of allTags) {
            if (!ids.has(String(t.groupId)) || !BRANCHES.includes(t.branch)) continue;
            const c = codeOfText(t.product); if (!c) continue;
            (tagsBy.get(c) || tagsBy.set(c, []).get(c)).push(t);
        }
        const dayMinus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);
        const d30 = dayMinus(STOCK_DATE, 29), d90 = dayMinus(STOCK_DATE, 89);
        const salesBy = new Map();
        for (const s of allSales) {
            if (!s.traced || !ids.has(String(s.groupId)) || !s.date || s.date < d90 || s.date > STOCK_DATE) continue;
            const c = codeOfText(s.product); if (!c) continue;
            (salesBy.get(c) || salesBy.set(c, []).get(c)).push(s);
        }
        const cells = [];
        let shortPcs = 0, overPcs = 0;
        for (const p of products) {
            const slabs = slabsOf.get(p.id) || [];
            if (!slabs.length) continue;
            const inSlab = slabs.map(() => new Map()), sold = slabs.map(() => ({ b30: {}, v90: new Map() }));
            for (const t of tagsBy.get(p.code) || []) {
                const k = slabAt(slabs, ct(t.carat)); if (k < 0) continue;
                (inSlab[k].get(t.branch) || inSlab[k].set(t.branch, []).get(t.branch)).push(t);
            }
            for (const s of salesBy.get(p.code) || []) {
                const w = ct(s.carat); const k = slabAt(slabs, w === null ? null : Math.abs(w)); if (k < 0) continue;
                if (s.date >= d30) sold[k].b30[s.branch] = (sold[k].b30[s.branch] ?? 0) + s.qty;
                const v = String(s.vendor ?? '').trim().toUpperCase() || 'UNKNOWN';
                sold[k].v90.set(v, (sold[k].v90.get(v) ?? 0) + s.qty);
            }
            slabs.forEach((slab, k) => {
                const per = BRANCHES.map((b) => ({ b, norm: norm.get(slab.id + '|' + b), list: inSlab[k].get(b) ?? [] })).filter((x) => typeof x.norm === 'number');
                for (const x of per) { if (x.list.length < x.norm) shortPcs += x.norm - x.list.length; else overPcs += x.list.length - x.norm; }
                if (!per.some((x) => x.list.length < x.norm)) return;
                const over = per.filter((x) => x.list.length > x.norm);
                cells.push({ category: p.name, mfg: '', design: '', code: p.code, slab: `${fmt(slab.lo)}–${fmt(slab.hi)} ct`,
                    branches: per.map((x) => [x.b, x.norm, x.list.length]),
                    sold30: Object.fromEntries(Object.entries(sold[k].b30).filter(([, n]) => n)),
                    vendors90: [...sold[k].v90].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3),
                    pieces: Object.fromEntries(over.map((x) => [x.b, x.list.filter(stillIn).sort((a, b) => (ct(a.carat) ?? 0) - (ct(b.carat) ?? 0))
                        .map((t) => [String(t.tag), t.weight, t.product, t.size, ct(t.carat)])])) });
            });
        }
        log(`\n✓ Diamond transfer: ${products.length} coded norm products, ${cells.length} short cells, short ${shortPcs}, over ${overPcs}`);
        return { id: 'diamond', title: 'Diamond', unit: 'ct', norms: 'ERP Weight / Carat Norm', cells, shortPcs, overPcs };
    })();

    /* ── stock snapshot (all collections), in the shape the merch site's stock API returns ── */
    const shown = built.reduce((n, b) => n + b.shown, 0);
    const totalsBy = Object.fromEntries(built.map((b) => [b.id, b.totals]));
    const hoTotalsBy = Object.fromEntries(built.map((b) => [b.id, b.hoTotals]));
    const fileName = `JewelDB stock · ${built.map((b) => b.imported.group.name).join(' + ')} · ${STOCK_DATE}.xlsx`;
    const id = crypto.createHash('sha256').update(`${fileName}|${shown}|${taxonomySha}|${salesRaw ? `${salesRaw.from}|${salesRaw.rows.length}` : ''}`).digest('hex');
    const uploadId = `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20, 32)}`;
    const uploadedAt = stock.pulledAt || new Date().toISOString();
    const current = { id: uploadId, fileName, stockDate: STOCK_DATE, uploadedAt, sha256: id,
        size: stock.size ?? stock.rows.length, sourceRows: shown, totals: totalsBy, headOfficeTotals: hoTotalsBy };
    const snapshot = {
        metadata: {
            bins: 'All bins in JewelDB stock (SP_StockReportsAllBranchsInHo)', branchIds: BRANCHES, collectionIds: built.map((b) => b.id),
            excludedCollections: {}, excludedLocations: {}, headOfficeId: HEAD_OFFICE,
            headOfficeTotals: hoTotalsBy,
            mappingRule: 'By code → master ID (SP_GET_PRODUCT_MAPPING_MASTERS): PRODUCT + GENDER + MFG TYPE + DESIGN code after "-". Code joins from aliases.json. A tag with no code is left out until it has one.',
            revision: `merch-${uploadId}`, sheetName: 'stock', sourceName: fileName, sourceRows: shown,
            sourceSha256: id, stockDate: STOCK_DATE, subtotalRows: 0, taxonomySha256: taxonomySha,
            totals: totalsBy, uploadId, uploadedAt, weightBasis: 'NW', weightUnit: 'net g',
        },
        records: built.flatMap((b) => b.records),
        pending: built.flatMap((b) => b.pending),
    };
    const turn = salesRaw ? { from: salesRaw.from, to: salesRaw.to, rule: TURN_RULE,
        collections: Object.fromEntries(built.map((b) => [b.id, b.turn])) } : null;

    return {
        /* Transfer and Order list views: every norm cell with a showroom below its norm:
           [{ category, mfg, design, slab, branches: [[branch, norm, stock]], pieces: { branch: [[tag, nw, product, size]] } (extra showrooms only),
              sold30: { branch: net pcs }, vendors90: [[vendor, net pcs]] (top 3) }]. */
        transfer: { stockDate: STOCK_DATE, branches: BRANCHES, zones: ZONES, normsFrom,
            collections: [...built.filter((b) => !b.normsOnly).map((b) => ({ id: b.id, title: b.title, ...b.transfer })), ...(diamondTransfer ? [diamondTransfer] : [])] },
        catalog: catalogOf([...built.filter((b) => !b.normsOnly), ...photoOnly], { stockDate: STOCK_DATE, from: salesRaw?.from ?? null, to: salesRaw?.to ?? null }),
        imports: built.map((b) => b.imported),
        /* The Norms view's showroom list (comparison.js): { id, name, normsFrom: { collection: NORM_BASE } }. */
        showrooms: BRANCHES.map((b) => ({ id: b, name: b === 'CHK' ? 'Sector 22' : b, fullName: branchName.get(b) || b,
            normsFrom: Object.fromEntries(Object.entries(normsFrom).filter(([, m]) => m[b]).map(([c]) => [c, BASE.from])) })),
        turn,
        current,
        snapshot,
        history: { entries: [current], currentId: uploadId },
        summary: Object.fromEntries(built.map((b) => [b.id, { shown: b.shown, hidden: b.hidden,
            categories: b.imported.group.categories.length, coverage: b.turn.coverage }])),
    };
}
