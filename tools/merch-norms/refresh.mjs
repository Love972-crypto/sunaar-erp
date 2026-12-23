/* One command to refresh the local merch site:  pull → build → check.
 *
 *   1. pull.mjs        VPS, READ ONLY: mapping masters SP + one day's stock → ./data
 *   2. build-data.mjs  map by code → master ID, write the site's data files
 *   3. check.mjs       totals, site load, dynamic tests
 *
 * The data in ./data is copied aside first. If any step fails, that copy is put back,
 * so the site keeps showing the last good day instead of a half-built one.
 * The server reads ./data on every request: after a refresh just reload the page.
 *
 * Run: node tools/merch-norms/refresh.mjs [YYYY-MM-DD]      (default: latest snapshot)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, 'data');
const SAVED = path.join(DATA, '.before-refresh');
const date = process.argv[2] || '';
if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    console.error(`Bad date "${date}" (want YYYY-MM-DD)`);
    process.exit(1);
}

const dataFiles = () => (fs.existsSync(DATA) ? fs.readdirSync(DATA) : [])
    .filter((f) => fs.statSync(path.join(DATA, f)).isFile());

function save() {
    fs.rmSync(SAVED, { recursive: true, force: true });
    fs.mkdirSync(SAVED, { recursive: true });
    for (const f of dataFiles()) fs.copyFileSync(path.join(DATA, f), path.join(SAVED, f));
}
function restore() {
    const kept = fs.readdirSync(SAVED);
    for (const f of dataFiles()) if (!kept.includes(f)) fs.rmSync(path.join(DATA, f));
    for (const f of kept) fs.copyFileSync(path.join(SAVED, f), path.join(DATA, f));
    fs.rmSync(SAVED, { recursive: true, force: true });
}
function fail(message) {
    restore();
    console.error(`\n✗ ${message}`);
    console.error('  The previous data was put back; the site still shows the last good day.');
    process.exit(1);
}
/* A day with no stock (wrong date, or the snapshot has not run yet) must not replace a good day. */
function stockPulled() {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA, 'stock-raw.json'), 'utf8'));
    if (!raw.rows?.length) fail(`No stock on the VPS for ${raw.stockDate || date || 'that date'} (0 tags).`);
}

const steps = [
    ['Pull from VPS (read only)', 'pull.mjs', date ? [date] : []],
    ['Build mapping', 'build-data.mjs', []],
    ['Check', 'check.mjs', []],
];

save();
const started = Date.now();
for (const [title, script, args] of steps) {
    console.log(`\n=== ${title} ===`);
    const run = spawnSync(process.execPath, [path.join(HERE, script), ...args], { stdio: 'inherit' });
    if (run.status !== 0) fail(`${title} failed (${script}, exit ${run.status ?? run.signal}).`);
    if (script === 'pull.mjs') stockPulled();
}
fs.rmSync(SAVED, { recursive: true, force: true });
const meta = JSON.parse(fs.readFileSync(path.join(DATA, 'stock-current.json'), 'utf8')).snapshot?.metadata || {};
console.log(`\n✓ Refreshed in ${Math.round((Date.now() - started) / 1000)} s · stock date ${meta.stockDate || '?'}`);
console.log('  Reload http://localhost:5190 to see it (the server does not need a restart).');
