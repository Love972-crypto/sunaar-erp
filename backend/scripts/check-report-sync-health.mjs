/* Read-only operator audit. Loads the configured database only after explicit
 * date arguments; no MSSQL calls, schema preparation or recovery mutations.
 * From backend/: node scripts/check-report-sync-health.mjs --from 2026-10-01 --to 2026-10-31
 * Redirect stdout to save the aggregate JSON. No customer/employee records. */
const args = process.argv.slice(2);
const usage = 'Usage: node scripts/check-report-sync-health.mjs --from YYYY-MM-DD --to YYYY-MM-DD (maximum 90 days)';
if (args.includes('--help')) { console.log(usage); process.exit(0); }
const options = {};
for (let i = 0; i < args.length; i += 2) {
    if (!['--from', '--to'].includes(args[i]) || !args[i + 1] || options[args[i].slice(2)] !== undefined) {
        console.error(usage); process.exit(2);
    }
    options[args[i].slice(2)] = args[i + 1];
}
if (!options.from || !options.to) { console.error(usage); process.exit(2); }
const { getReportSyncHealth } = await import('../src/services/reportSyncHealth.service.js');
const { pool } = await import('../src/config/db.js');
try { console.log(JSON.stringify(await getReportSyncHealth(options), null, 2)); }
catch (error) {
    console.error(JSON.stringify({ error: error.code || 'REPORT_SYNC_HEALTH_FAILED',
        message: error.status === 400 ? error.message : 'Read-only sync audit failed; inspect server logs or database availability.' }));
    process.exitCode = 1;
} finally { await pool.end(); }
