/* GAP-12: the one documented database setup command must create everything
 * the app writes to.
 *
 * `node db/migrate.js` applies a hand-written list of files. Three files were
 * missing from it for months - migrations/2026_05_28_inventory_parity.sql (the
 * only creator of inventory.sync_log, inventory.system_flags,
 * inventory.branch_day_sync and inventory.branch_heal_queue),
 * migrations/2026_05_28_stock_uk_branch_fix.sql (the widened stock natural key
 * the import inserts against) and migrations/2026_05_28_analytics_ledger.sql
 * (every analytics ledger table). They had been applied once, by hand, through
 * scripts/run-analytics-migration.mjs, which is not an npm script and appears
 * in no document. So the live database was fine and a REBUILT one was not: the
 * stock import failed on its first run, and the safety net that re-fetches a
 * showroom missing from a snapshot would not exist at all. A day's stock can
 * never be fetched again, so a missing safety net is a lost day.
 *
 * This suite reads files only. It opens no connection and needs no database.
 * A new .sql file that nobody registers fails it, unless it is named in
 * SHELVED below with the reason it is deliberately not applied.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db');
const MIGRATIONS_DIR = path.join(DB_DIR, 'migrations');

/* Files that are deliberately NOT in the migrate list, each with the reason.
 * Adding to this list is a decision, which is exactly why it is written down
 * here rather than left as an absence. */
const SHELVED = Object.freeze({
    '2026_05_27_vendor_buy_index.sql': 'One-shot index build for a vendor buy report that was never shipped.',
    '2026_07_22_remove_advance_order_spec_defaults.sql': 'One-shot column-default removal, already applied; it drops defaults the schema no longer declares.',
    'mssql-grants.sql': 'Runs against the MSSQL source server, not this PostgreSQL database.',
    'analytics-schema.sql': 'Superseded by migrations/2026_05_28_analytics_ledger.sql, which creates the same analytics tables.',
});

const readMigrateList = () => {
    const source = fs.readFileSync(path.join(DB_DIR, 'migrate.js'), 'utf8');
    const start = source.indexOf('const files = [');
    assert.ok(start > 0, 'db/migrate.js must declare its file list as `const files = [`');
    const end = source.indexOf('\n    ];', start);
    assert.ok(end > start, 'db/migrate.js file list must end with a closing `];`');
    const block = source.slice(start, end);
    return [...block.matchAll(/'([^']+\.sql)'/g)].map((match) => match[1]);
};

const files = readMigrateList();
const listed = new Set(files);

test('every .sql file in backend/db is either applied by db/migrate.js or shelved with a reason', () => {
    const candidates = [
        ...fs.readdirSync(DB_DIR).filter((name) => name.endsWith('.sql')),
        ...fs.readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).map((name) => `migrations/${name}`),
    ];
    const unregistered = candidates.filter((name) => !listed.has(name) && !SHELVED[path.basename(name)]);
    assert.deepEqual(unregistered, [],
        'these .sql files are applied by nothing: register them in backend/db/migrate.js, or add them to SHELVED with the reason');
    // Every listed file exists: migrate.js skips a missing path silently.
    for (const name of files) assert.ok(fs.existsSync(path.join(DB_DIR, name)), `${name} is listed but does not exist`);
    // Nothing is both listed and shelved.
    for (const name of files) assert.equal(SHELVED[path.basename(name)], undefined, `${name} is both listed and shelved`);
});

test('the three Daily Stock Ledger files are registered, after schema.sql and before the file that widens their CHECK', () => {
    const at = (name) => {
        const index = files.indexOf(name);
        assert.ok(index >= 0, `${name} must be registered in backend/db/migrate.js`);
        return index;
    };
    const schema = at('schema.sql');
    const parity = at('migrations/2026_05_28_inventory_parity.sql');
    const stockKey = at('migrations/2026_05_28_stock_uk_branch_fix.sql');
    const ledger = at('migrations/2026_05_28_analytics_ledger.sql');
    // The key widen and the parity tables need inventory.stock_snapshots and core.branches.
    assert.ok(parity > schema && stockKey > schema && ledger > schema, 'all three need schema.sql first');
    assert.ok(ledger < at('migrations/2026_09_23_ledger_sync_log_partial.sql'),
        "the ledger tables must exist before the file that widens ledger_sync_log's status CHECK");
    // The roster view reads every other schema, so it stays last.
    // sells is a column on that view. The column is added first; the roster
    // file is the only CREATE OR REPLACE, so a later deploy does not drop it.
    assert.ok(files.includes('migrations/2026_09_28_branch_sells.sql'), 'sells must be registered');
    assert.ok(files.indexOf('migrations/2026_09_28_branch_sells.sql') < files.indexOf('migrations/2026_08_19_branch_roster.sql'),
        'sells is added before the roster view selects it');
    assert.equal(files.at(-1), 'migrations/2026_08_19_branch_roster.sql');
    const rosterSql = fs.readFileSync(path.join(DB_DIR, 'migrations/2026_08_19_branch_roster.sql'), 'utf8');
    const sellsSql = fs.readFileSync(path.join(DB_DIR, 'migrations/2026_09_28_branch_sells.sql'), 'utf8');
    assert.match(rosterSql, /b\.state,\s*--[\s\S]*b\.sells/);
    assert.doesNotMatch(sellsSql, /CREATE\s+(OR\s+REPLACE\s+)?VIEW/i, 'the sells file must not replace the roster view');
});

test('the newly registered files are idempotent, schema-qualified and transactional', () => {
    for (const name of ['migrations/2026_05_28_inventory_parity.sql', 'migrations/2026_05_28_stock_uk_branch_fix.sql',
        'migrations/2026_05_28_analytics_ledger.sql']) {
        // Prose is not DDL: strip /* */ blocks and -- line comments first.
        const sql = fs.readFileSync(path.join(DB_DIR, name), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, ' ')
            .replace(/--.*$/gm, ' ');
        assert.match(sql, /\bBEGIN;/, `${name} must be one transaction`);
        assert.match(sql, /\bCOMMIT;/, `${name} must be one transaction`);
        for (const created of sql.matchAll(/CREATE TABLE(?! IF NOT EXISTS)\s+(\S+)/gi)) {
            assert.fail(`${name} creates ${created[1]} without IF NOT EXISTS`);
        }
        for (const created of sql.matchAll(/CREATE TABLE IF NOT EXISTS\s+([A-Za-z_][\w.]*)/gi)) {
            assert.match(created[1], /^(analytics|inventory|core|vendors|audit|sales|crm|payments|orders|targets|collections|kitty|identity|hr|integrations)\./,
                `${name} must create ${created[1]} in a named schema, never in public`);
        }
        assert.doesNotMatch(sql, /\bDROP TABLE\b/i, `${name} must never drop a table`);
        assert.doesNotMatch(sql, /\bTRUNCATE\b/i, `${name} must never truncate`);
    }
});

/* The concrete break GAP-12 named: stockStorage.service.js inserts against
 * ON CONFLICT (snapshot_date, _tag_id, _branch_id), and on a freshly migrated
 * database that conflict target existed only if the widen ran. Every conflict
 * target the code uses against the stock snapshots table must be backed by a
 * unique constraint or index that a REGISTERED file creates. */
test('every ON CONFLICT target used against inventory.stock_snapshots is created by a registered file', () => {
    const srcDir = path.join(DB_DIR, '..', 'src');
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory()
        ? walk(path.join(dir, entry.name))
        : (entry.name.endsWith('.js') ? [path.join(dir, entry.name)] : [])));
    const normalise = (columns) => columns.split(',').map((column) => column.trim()).filter(Boolean).sort().join(',');

    const targets = new Set();
    for (const file of walk(srcDir)) {
        const source = fs.readFileSync(file, 'utf8');
        for (const insert of source.matchAll(/INSERT INTO\s+(?:inventory\.)?stock_snapshots\b/gi)) {
            const tail = source.slice(insert.index, insert.index + 1500);
            const conflict = tail.match(/ON CONFLICT\s*\(([^)]*)\)/i);
            if (conflict) targets.add(normalise(conflict[1]));
        }
    }
    assert.ok(targets.size > 0, 'the stock import must still insert with an ON CONFLICT target');

    /* Collect unique keys THAT BELONG TO inventory.stock_snapshots only. A bare
       scan for `UNIQUE (...)` anywhere in the registered SQL would be satisfied
       by a key with the same column names on some unrelated table, so the suite
       could pass while the stock table's own key was missing - which is exactly
       the failure GAP-12 named. Three shapes carry a unique key onto a table:
       an inline clause in its CREATE TABLE, ALTER TABLE ... ADD ... UNIQUE, and
       CREATE UNIQUE INDEX ... ON <table>. */
    const parenBody = (sql, openIndex) => {
        let depth = 0;
        for (let i = openIndex; i < sql.length; i += 1) {
            if (sql[i] === '(') depth += 1;
            else if (sql[i] === ')') { depth -= 1; if (depth === 0) return sql.slice(openIndex + 1, i); }
        }
        return '';
    };
    const stockUniqueKeys = (raw) => {
        // Prose is not DDL: the migration's own header describes the old key in a comment.
        const sql = raw.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, ' ');
        const keys = new Set();
        for (const created of sql.matchAll(/CREATE TABLE(?:\s+IF NOT EXISTS)?\s+(?:inventory\.)?stock_snapshots\s*\(/gi)) {
            const body = parenBody(sql, created.index + created[0].length - 1);
            for (const unique of body.matchAll(/(?:^|,)\s*(?:CONSTRAINT\s+[A-Za-z_]\w*\s+)?UNIQUE\s*\(([^)]*)\)/gi)) keys.add(normalise(unique[1]));
        }
        for (const altered of sql.matchAll(/ALTER TABLE\s+(?:ONLY\s+)?(?:inventory\.)?stock_snapshots\b/gi)) {
            const semicolon = sql.indexOf(';', altered.index);
            const tail = sql.slice(altered.index, semicolon < 0 ? sql.length : semicolon);
            for (const unique of tail.matchAll(/ADD\s+(?:CONSTRAINT\s+[A-Za-z_]\w*\s+)?UNIQUE\s*\(([^)]*)\)/gi)) keys.add(normalise(unique[1]));
        }
        for (const index of sql.matchAll(
            /CREATE UNIQUE INDEX(?:\s+CONCURRENTLY)?(?:\s+IF NOT EXISTS)?\s+[A-Za-z_]\w*\s+ON\s+(?:ONLY\s+)?(?:inventory\.)?stock_snapshots\s*(?:USING\s+\w+\s*)?\(([^)]*)\)/gi)) {
            keys.add(normalise(index[1]));
        }
        return keys;
    };
    const available = new Set();
    for (const name of files) for (const key of stockUniqueKeys(fs.readFileSync(path.join(DB_DIR, name), 'utf8'))) available.add(key);
    assert.ok(available.size > 0,
        'no registered .sql file puts a unique key on inventory.stock_snapshots at all');

    for (const target of targets) {
        assert.ok(available.has(target),
            `ON CONFLICT (${target}) on inventory.stock_snapshots is backed by no unique key that db/migrate.js creates`);
    }
    assert.ok(targets.has(normalise('snapshot_date, _tag_id, _branch_id')),
        'the widened showroom-scoped stock key is the one the import writes against');
});

/* Owner 16-Oct-2026: "Carry to next cycle, cut on last" is a third value of
 * targets.incentive_settings.kitty_negative_basis. A fresh build gets it from
 * the inline CHECK in targets-schema.sql; an older database only from the
 * widen, which needs the table that file creates, so it runs after it. */
test('the Kitty negative-basis widen is registered after targets-schema.sql, guarded and transactional, and lists the same three values as a fresh build', () => {
    const widen = 'migrations/2026_10_16_kitty_carry_next_period.sql';
    assert.ok(files.indexOf('targets-schema.sql') >= 0, 'targets-schema.sql must be registered');
    assert.ok(files.indexOf(widen) > files.indexOf('targets-schema.sql'), `${widen} must follow targets-schema.sql`);
    const strip = (raw) => raw.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, ' ');
    const sql = strip(fs.readFileSync(path.join(DB_DIR, widen), 'utf8'));
    assert.match(sql, /\bBEGIN;/);
    assert.match(sql, /\bCOMMIT;/);
    assert.match(sql, /to_regclass\('targets\.incentive_settings'\) IS NULL/, 'a database without the table is left untouched');
    assert.doesNotMatch(sql, /\b(DROP TABLE|TRUNCATE|DELETE|UPDATE|INSERT)\b/i, 'the widen changes no row');
    const three = /CHECK \(kitty_negative_basis IN \('fixed_pct','prev_period_slab','carry_next_period'\)\)/;
    assert.match(sql, three);
    assert.match(strip(fs.readFileSync(path.join(DB_DIR, 'targets-schema.sql'), 'utf8')), three);
});
