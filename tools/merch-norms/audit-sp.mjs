/* Audit (owner 2026-12-17): "dbo.SP_GET_PRODUCT_MAPPING_MASTERS is sp hr ek chez hmare ismai aarhe hai ya nhi,
 * joh nhi aarhi hai uski tag id dedo".  READ ONLY, laptop only.
 *
 * Reads the live SP master and the latest stock snapshot over ssh (pull.mjs pullRemote, BEGIN READ ONLY on the
 * server), runs the page's own builder (build.js, unchanged: a copy of its text with four counting hooks is
 * loaded from the scratch folder) and writes, for every stock tag, whether it reaches the Merch page and if
 * not, why. Then, for every SP master row (group, product, gender, MFG, design): its tags in stock, how many
 * are on the page, and the tag IDs that are not.
 *
 *   node tools/merch-norms/audit-sp.mjs <out.json> [YYYY-MM-DD]
 * Then tools/merch-norms/audit-sp.py <out.json> <out.xlsx> makes the Excel.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pullRemote } from './pull.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SVC = path.resolve(HERE, '..', '..', 'backend', 'src', 'services', 'merchNorms');
const OUT = process.argv[2];
const DATE = process.argv[3] || '';
if (!OUT) throw new Error('usage: node audit-sp.mjs <out.json> [YYYY-MM-DD]');

const { readConfig } = await import(pathToFileURL(path.join(SVC, 'config.js')).href);
const mapping = await import(pathToFileURL(path.join(SVC, 'mapping.js')).href);

/* build.js with hooks: every tag of a collection gets a status in globalThis.__audit. */
let src = fs.readFileSync(path.join(SVC, 'build.js'), 'utf8');
const hook = (from, to) => { if (src.split(from).length !== 2) throw new Error('audit hook anchor: ' + from); src = src.replace(from, to); };
hook("from './mapping.js'", `from '${pathToFileURL(path.join(SVC, 'mapping.js')).href}'`);
hook("from './source.js'", `from '${pathToFileURL(path.join(SVC, 'source.js')).href}'`);
hook("        const hidden = groupTags.filter((t) => t.r.status === 'hidden');",
    "        const hidden = groupTags.filter((t) => t.r.status === 'hidden');\n        for (const t of hidden) globalThis.__audit.push({ tag: String(t.tag), coll: GROUP, status: 'no-code', missing: t.r.missing });");
hook("            if (!LOCS.includes(t.branch)) { skipped.push(`${t.branch}:${t.tag}`); continue; }",
    "            if (!LOCS.includes(t.branch)) { skipped.push(`${t.branch}:${t.tag}`); globalThis.__audit.push({ tag: String(t.tag), coll: GROUP, status: 'other-location' }); continue; }");
hook("            if (reason) {",
    "            globalThis.__audit.push({ tag: String(t.tag), coll: GROUP, status: reason ? 'pending-' + reason : 'shown', unknown: t.r.unknown });\n            if (reason) {");
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'merch-audit-')), 'build-audit.mjs');
fs.writeFileSync(tmp, src);
const { buildMerch, showroomsOf, HEAD_OFFICE } = await import(pathToFileURL(tmp).href);

console.error('reading the SP master and the stock (read only)…');
const data = await pullRemote(DATE, { withSales: false });
const cfg = readConfig();
globalThis.__audit = [];
const result = buildMerch({ masters: data.masters, stock: data.stock, sales: null, diamondNorms: data.diamondNorms ?? null, branches: data.branches ?? null, ...cfg });
const byTag = new Map(globalThis.__audit.map((a) => [a.tag, a]));

const index = mapping.indexMasters(data.masters);
const aliases = mapping.loadAliases(cfg.aliasFile, index);
const SHOWROOMS = showroomsOf(data.branches);
const LOCS = [...SHOWROOMS, HEAD_OFFICE];
const collOfGroup = new Map(cfg.config.collections.map((c) => [String(c.groupId), c.id]));
const diamondCfg = (cfg.config.photoOnly || []).find((c) => c.id === 'diamond');
const diamondGroups = new Set((diamondCfg?.groupIds || []).map(String));

/* Diamond: on the page (Transfer / Order list / photos) when its product code is in the SP master and the
   ERP Weight / Carat Norm has that product with a carat slab for the tag's carat (build.js diamondTransfer). */
const lists = (await import(pathToFileURL(path.join(SVC, 'source.js')).href)).masterCodeLists(data.masters).product;
const key = (v) => String(v ?? '').replace(/^ +| +$/g, '').toUpperCase();
const dn = data.diamondNorms;
const dProducts = dn ? dn.products.filter(([, , hidden]) => !hidden).map(([id, name]) => ({ id, name, code: lists.byName.get(key(name)) || '' })).filter((p) => p.code) : [];
const dSlabs = new Map();
if (dn) for (const [id, pid, lo, hi] of dn.slabs) (dSlabs.get(pid) || dSlabs.set(pid, []).get(pid)).push({ id, lo, hi });
const dByCode = new Map(dProducts.map((p) => [p.code, dSlabs.get(p.id) || []]));
const slabAt = (slabs, w) => { if (w === null || !slabs.length) return -1; const top = Math.max(...slabs.map((s) => s.hi)); return slabs.findIndex((s) => w >= s.lo && (w < s.hi || (s.hi === top && w === top))); };
const ctOf = (v) => { const n = Number(String(v ?? '').trim()); return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null; };

const cols = data.stock.columns;
const tags = data.stock.rows.map((r) => {
    const t = Object.fromEntries(cols.map((c, i) => [c, r[i]]));
    t.tag = String(t.tag); t.branch = String(t.branch ?? '').toUpperCase();
    t.groupId = mapping.groupIdOf(t.category, index);
    t.r = mapping.resolveTag(t, index, aliases);
    let coll = collOfGroup.get(String(t.groupId)) || (diamondGroups.has(String(t.groupId)) ? 'diamond' : null);
    let status;
    if (!t.groupId) status = 'group-not-in-master';
    else if (!coll) status = 'group-not-on-page';
    else if (coll === 'diamond') {
        if (t.r.status === 'hidden') status = 'no-code';
        else if (!LOCS.includes(t.branch)) status = 'other-location';
        else {
            const pc = mapping.codeOf(t.product);
            if (!pc || !index.product.byCode.get(pc)) status = 'code-not-in-master';
            else if (!dByCode.has(pc)) status = 'diamond-no-erp-norm';
            else if (!dByCode.get(pc).length) status = 'diamond-no-slabs';
            else if (slabAt(dByCode.get(pc), ctOf(t.carat)) < 0) status = 'diamond-carat-outside-slabs';
            else status = t.branch === HEAD_OFFICE ? 'shown-head-office' : 'shown';
        }
    } else {
        const a = byTag.get(t.tag);
        status = a ? a.status : 'not-counted';
        if (status === 'shown' && t.branch === HEAD_OFFICE) status = 'shown-head-office';
    }
    return { tag: t.tag, branch: t.branch, category: t.category, groupId: t.groupId, coll, status,
        product: t.product ?? '', gender: t.gender ?? '', mfg: t.mfg ?? '', design: t.design ?? '', size: t.size ?? '', nw: t.nw ?? '', carat: t.carat ?? '',
        codes: t.r.codes, missing: t.r.missing || [], unknown: t.r.unknown || [],
        ids: t.r.src ? Object.fromEntries(Object.entries(t.r.src).map(([f, row]) => [f, row ? row.id : null])) : {} };
});

/* Every SP master row: its tags in stock, on the page, and the tag IDs that are not. */
const isShown = (s) => s === 'shown' || s === 'shown-head-office';
const masterRows = [];
for (const row of data.masters.group) {
    const list = tags.filter((t) => String(t.groupId) === String(row.id));
    masterRows.push({ field: 'group', id: String(row.id), code: '', name: String(row.name).trim(), active: !!row.active, tags: list });
}
for (const field of ['product', 'gender', 'mfg', 'design']) {
    for (const row of data.masters[field]) {
        const list = tags.filter((t) => String(t.ids[field] ?? '') === String(row.id));
        masterRows.push({ field, id: String(row.id), code: String(row.code).trim(), name: String(row.name).trim(), active: !!row.active, tags: list });
    }
}
const out = {
    stockDate: data.stock.stockDate, masterPulledAt: data.masters.pulledAt, showrooms: SHOWROOMS, headOffice: HEAD_OFFICE,
    summary: result.summary,
    tags: tags.map(({ ids, ...t }) => t),
    master: masterRows.map((m) => ({ field: m.field, id: m.id, code: m.code, name: m.name, active: m.active,
        inStock: m.tags.length, shown: m.tags.filter((t) => isShown(t.status)).length,
        notShown: m.tags.filter((t) => !isShown(t.status)).map((t) => [t.tag, t.status]) })),
};
fs.writeFileSync(OUT, JSON.stringify(out));
const count = {};
for (const t of tags) count[t.status] = (count[t.status] || 0) + 1;
console.log(JSON.stringify({ stockDate: out.stockDate, tags: tags.length, count, masterRows: masterRows.length,
    masterUnused: masterRows.filter((m) => !m.tags.length).length, masterPartly: masterRows.filter((m) => m.tags.some((t) => !isShown(t.status))).length }, null, 1));
fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
process.exit(0);
