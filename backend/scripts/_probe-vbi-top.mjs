/* Quick top-10 VBI sanity check. Run after any migration / refresh. */
import 'dotenv/config';
import { pool } from '../src/config/db.js';
(async () => {
    try {
        const { rows } = await pool.query(`
            SELECT
                action_label,
                canonical_vendor_name,
                final_vbi,
                vbi_90d,
                vbi_180d,
                vbi_365d,
                confidence_avg,
                vendor_age_days,
                sold_pcs_365d,
                current_stock_pcs
              FROM analytics.vendor_buy_index_vendor_v
             ORDER BY action_label,
                      final_vbi DESC NULLS LAST
             LIMIT 20
        `);
        for (const r of rows) {
            console.log(
                r.action_label.padEnd(18),
                r.canonical_vendor_name.padEnd(36),
                'fVBI', String(r.final_vbi).padStart(5),
                '90d', String(r.vbi_90d).padStart(5),
                'conf', String(r.confidence_avg).padStart(5),
                'age', String(r.vendor_age_days).padStart(4) + 'd',
                'sold', String(r.sold_pcs_365d).padStart(5),
                'stock', String(r.current_stock_pcs).padStart(5),
            );
        }
    } finally { await pool.end(); }
})();
