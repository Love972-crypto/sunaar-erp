/* One-off repro for GET /api/org/norms/products/:id/mfg-types 500.
   Calls the service directly — same reads the live endpoint performs. */
import { getMfgTypeGrid } from '../src/services/norm.service.js';
import { pool } from '../src/config/db.js';

const productId = Number(process.argv[2] || 3);
const date = process.argv[3] || '2026-06-11';

try {
    const grid = await getMfgTypeGrid(productId, date);
    if (!grid) {
        console.log(`Product ${productId} not found (404 path).`);
    } else {
        console.log('OK — top-level keys:', Object.keys(grid).join(', '));
        console.log('mfgTypes:', grid.mfgTypes.length,
                    '| slabs:', grid.slabs.length,
                    '| branches:', grid.branches.length);
        console.log('meta.topSlabId:', grid.meta.topSlabId,
                    '| meta.snapshotDate:', grid.meta.snapshotDate,
                    '| meta.salesFyLabel:', grid.meta.salesFyLabel);
    }
} catch (err) {
    console.error('FAILED:', err.constructor.name, '—', err.message);
} finally {
    await pool.end();
}
