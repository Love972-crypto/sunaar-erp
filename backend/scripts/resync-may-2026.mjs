import 'dotenv/config';
import { syncMonth } from '../src/services/sales.service.js';
import { pool } from '../src/config/db.js';

console.log('Starting May 2026 re-sync from MSSQL...');
try {
    const res = await syncMonth('2026-05', { source: 'manual-bugfix-pk-qty' });
    console.log(JSON.stringify(res, null, 2));
} catch (e) {
    console.error('SYNC FAIL:', e.message);
    process.exitCode = 1;
}
await pool.end();
