import 'dotenv/config';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';

// Targeted, additive migration: never runs unrelated pending ERP migrations.
const client = await pool.connect();
try {
    const schema = await client.query("SELECT 1 FROM information_schema.schemata WHERE schema_name='integrations'");
    if (!schema.rowCount) throw new Error('The approved integrations schema must exist first.');
    await client.query('BEGIN');
    await client.query(await fs.readFile(new URL('../db/ai-chat-schema.sql', import.meta.url), 'utf8'));
    const tables = await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema='integrations' AND table_name IN ('ai_conversations','ai_messages','ai_settings') ORDER BY table_name");
    if (tables.rowCount !== 3) throw new Error('AI chat schema verification failed.');
    await client.query('COMMIT');
    console.log('AI chat migration applied: integrations.ai_conversations, integrations.ai_messages and integrations.ai_settings.');
} catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('AI chat migration failed:', error.code || error.message);
    process.exitCode = 1;
} finally {
    client.release();
    await pool.end();
}
