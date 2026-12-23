/* Merch norms — the owner-editable configuration, read from ./config:
 *   aliases.json      code → code joins (old product codes, FA = FP, VB → BABY)
 *   divisions.json    collections (Category Group ID), divisions (product code × gender code),
 *                     weight slabs, and the stock turn number ("turn" / "defaultTurn")
 *   excel/*.json      the owner's Excel tree per collection, only for the "in Excel?" flag
 *   site-groups.json  the merch site's own group fields
 *   norms.json        norms per showroom from the owner's norms sheet (tools/merch-norms/norms-sheet.py)
 *   local-slabs.json  weight slabs added in Edit norms on the Norms page (localSlabs.js); optional
 * Read on every call so an edit shows on the next build (no restart).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONFIG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'config');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/* The merch site's own data (its data.js: Diamond and PJWS norms from the owner's workbook) and
   that workbook. Served only to signed-in users (/api/stock/merch/base, /workbook); never public. */
export const SITE_BASE_FILE = path.join(CONFIG_DIR, 'site-base.json');
export const WORKBOOK_FILE = path.join(CONFIG_DIR, 'norms.xlsx');
export const WORKBOOK_NAME = 'CHK_Diamond_PJWS_full_norms.xlsx';
let base = { mtime: 0, text: '' };
/** site-base.json as text (read again when the file changes). */
export function readSiteBase() {
    const mtime = fs.statSync(SITE_BASE_FILE).mtimeMs;
    if (mtime !== base.mtime) base = { mtime, text: fs.readFileSync(SITE_BASE_FILE, 'utf8') };
    return base.text;
}

/** A cheap stamp of the config files (name, time, size): a change means the model must be built again. */
export function configStamp() {
    const excel = path.join(CONFIG_DIR, 'excel');
    const files = ['divisions.json', 'aliases.json', 'site-groups.json', 'norms.json', 'local-slabs.json'].map((f) => path.join(CONFIG_DIR, f))
        .concat(fs.existsSync(excel) ? fs.readdirSync(excel).sort().map((f) => path.join(excel, f)) : []);
    return files.map((f) => {
        try { const s = fs.statSync(f); return `${path.basename(f)}:${s.mtimeMs}:${s.size}`; } catch { return `${path.basename(f)}:-`; }
    }).join('|');
}

/** divisions.json normBase ({ from, skip }), for the Stock overview's ERP norms (the page applies it). */
export function readNormBase() {
    const nb = readJson(path.join(CONFIG_DIR, 'divisions.json')).normBase || {};
    return { from: String(nb.from || 'MMK').toUpperCase(), skip: (nb.skip || []).map((b) => String(b).toUpperCase()) };
}

/* Weight slabs added in Edit norms (localSlabs.js says the shape). A file that is missing or broken counts as none. */
export const LOCAL_SLABS_FILE = path.join(CONFIG_DIR, 'local-slabs.json');
export function readLocalSlabs() {
    try { const v = readJson(LOCAL_SLABS_FILE); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
export function writeLocalSlabs(value) {
    const tmp = LOCAL_SLABS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
    fs.renameSync(tmp, LOCAL_SLABS_FILE);
}

export function readConfig() {
    const config = readJson(path.join(CONFIG_DIR, 'divisions.json'));
    const excelTrees = {};
    for (const c of config.collections) {
        const file = c.excelTree && path.join(CONFIG_DIR, 'excel', c.excelTree);
        if (file && fs.existsSync(file)) excelTrees[c.excelTree] = readJson(file);
    }
    return {
        aliasFile: readJson(path.join(CONFIG_DIR, 'aliases.json')),
        config,
        excelTrees,
        siteGroups: readJson(path.join(CONFIG_DIR, 'site-groups.json')).groups,
        norms: fs.existsSync(path.join(CONFIG_DIR, 'norms.json')) ? readJson(path.join(CONFIG_DIR, 'norms.json')) : null,
        localSlabs: readLocalSlabs(),
    };
}
