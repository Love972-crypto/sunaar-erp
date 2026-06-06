/* ───────────────────────────────────────────────────────────────────────
   Apply the Vendor Buy Index migration to whichever Postgres the backend
   is configured to talk to (DB_HOST etc. via .env). Uses the existing pool
   so credentials never appear in stdout.

   Run once per environment:
     node backend/scripts/run-vbi-migration.mjs
   ─────────────────────────────────────────────────────────────────── */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/config/db.js';

const here    = path.dirname(fileURLToPath(import.meta.url));
const sqlPath = path.resolve(here, '../db/migrations/2026_05_27_vendor_buy_index.sql');

const fmtMs = (ms) => `${(ms / 1000).toFixed(2)}s`;

(async () => {
    const overallStart = Date.now();
    let exitCode = 0;
    try {
        if (!fs.existsSync(sqlPath)) {
            throw new Error(`Migration file not found: ${sqlPath}`);
        }
        const sql = fs.readFileSync(sqlPath, 'utf8');
        console.log(`[vbi-migration] Reading SQL (${sql.length} bytes) from ${sqlPath}`);
        console.log(`[vbi-migration] Target: ${process.env.DB_HOST || '?'}/${process.env.DB_NAME || '?'} as ${process.env.DB_USER || '?'}`);

        console.log(`[vbi-migration] Applying migration...`);
        const t0 = Date.now();
        await pool.query(sql);
        console.log(`[vbi-migration] ✅ Migration applied in ${fmtMs(Date.now() - t0)}`);

        console.log(`[vbi-migration] First-time refresh of all MVs (may take 30-90s)...`);
        const t1 = Date.now();
        const { rows: refresh } = await pool.query('SELECT * FROM analytics.refresh_vbi_pipeline()');
        console.log(`[vbi-migration] ✅ Refresh complete in ${fmtMs(Date.now() - t1)}`);
        for (const r of refresh) {
            console.log(`  - ${r.mv.padEnd(28)} ${String(r.duration_ms).padStart(6)} ms`);
        }

        console.log(`[vbi-migration] Health check:`);
        const { rows: health } = await pool.query('SELECT * FROM analytics.vbi_health_v');
        for (const h of health) {
            const flag = h.status === 'OK' ? '✅' : h.status === 'INFO' ? 'ℹ️' : '⚠️';
            console.log(`  ${flag} ${h.metric.padEnd(24)} = ${String(h.value).padEnd(28)} [${h.status}]`);
        }

        const { rows: vc } = await pool.query(
            'SELECT COUNT(*)::int AS n FROM analytics.vendor_buy_index_vendor_v'
        );
        console.log(`[vbi-migration] vendor_buy_index_vendor_v rows: ${vc[0].n}`);

        const { rows: byAction } = await pool.query(`
            SELECT action_label, COUNT(*)::int AS n
              FROM analytics.vendor_buy_index_vendor_v
             GROUP BY action_label
             ORDER BY n DESC
        `);
        if (byAction.length > 0) {
            console.log(`[vbi-migration] Action label distribution:`);
            for (const a of byAction) {
                console.log(`  - ${a.action_label.padEnd(20)} ${String(a.n).padStart(6)}`);
            }
        }

        const { rows: dup } = await pool.query(`
            SELECT COUNT(*)::int AS n
              FROM analytics.vendor_canonical_mv
             WHERE spelling_count >= 2
        `);
        if (dup[0].n > 0) {
            console.log(`[vbi-migration] ⚠️  ${dup[0].n} canonical vendors merged ≥ 2 spellings — review top 50:`);
            console.log(`     SELECT canonical_vendor_name, aka_spellings, spelling_count`);
            console.log(`       FROM analytics.vendor_canonical_mv WHERE spelling_count >= 2`);
            console.log(`      ORDER BY spelling_count DESC LIMIT 50;`);
            console.log(`     Add override via analytics.vendor_canonical_overrides if a false merge is found.`);
        } else {
            console.log(`[vbi-migration] No multi-spelling canon merges (clean).`);
        }

        console.log(`[vbi-migration] ✅ DONE in ${fmtMs(Date.now() - overallStart)}`);
    } catch (err) {
        console.error(`[vbi-migration] ❌ FAILED:`, err.message);
        if (err.code)     console.error(`  code:     ${err.code}`);
        if (err.position) console.error(`  position: ${err.position}`);
        if (err.detail)   console.error(`  detail:   ${err.detail}`);
        if (err.hint)     console.error(`  hint:     ${err.hint}`);
        exitCode = 1;
    } finally {
        await pool.end();
        process.exit(exitCode);
    }
})();
