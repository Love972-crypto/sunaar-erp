import 'dotenv/config';
import { pool } from '../src/config/db.js';

const run = async () => {
    try {
        const all = await pool.query('SELECT id, code, name, city, is_active FROM core.branches ORDER BY id');
        console.log('ALL branches in core.branches:');
        console.table(all.rows);

        const snap = await pool.query(`
            SELECT _branch_id, _branch_code, COUNT(*) AS rows
              FROM inventory.stock_snapshots
             WHERE snapshot_date = '2026-05-26'
             GROUP BY _branch_id, _branch_code
             ORDER BY _branch_id
        `);
        console.log('\nBranches in snap(2026-05-26):');
        console.table(snap.rows);
    } finally {
        await pool.end();
    }
};
run();
