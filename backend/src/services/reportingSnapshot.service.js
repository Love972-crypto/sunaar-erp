import { pool } from '../config/db.js';

// One request sees one roster/fact snapshot. Call schema preparation beforehand.
export const withReportingSnapshot = async work => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* Preserve the original read failure. */ }
        throw error;
    } finally { client.release(); }
};
