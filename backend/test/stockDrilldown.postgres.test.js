import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import { byCategory } from '../src/controllers/stock.controller.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

process.env.TZ = 'Asia/Kolkata';
/* The helper refuses ?host= overrides and non-loopback hosts, requires
   DOTENV_CONFIG_PATH=NUL, skips a database that is not empty (schemas and
   views as well as tables), and, because the controller reads through the
   application pool, requires DB_HOST/DB_PORT/DB_NAME to target the same
   database and proves that pool is connected to it. */
const disposable = await requireDisposableUrl('STOCK_DRILL_TEST_URL', /^sunaar_stock_drill_test_\d+$/, { appPool: pool });
after(() => disposable.close());
test('owned PostgreSQL stock drill: deterministic unique paging and honest source totals', { skip: disposable.skip }, async t => {
    const client = new pg.Client(disposable.connection); await client.connect();
    const date = '2026-09-13', admin = { role: 'admin', account_type: 'admin', sub: 1 };
    const read = async (query = {}, user = admin, cat = 'gold-plain') => {
        const state = { status: 200 }; const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return body; } };
        await byCategory({ query: { date, ...query }, user, params: { cat } }, res);
        assert.equal(state.status, 200, state.body?.message); return JSON.parse(JSON.stringify(state.body));
    };
    const prove = async branch => {
        const row = (await client.query(`SELECT COUNT(*)::integer AS pieces,md5(COALESCE(string_agg((to_jsonb(ss)-'id'-'created_at'-'source')::text,E'\n' ORDER BY _tag_id),'')) AS fingerprint
            FROM inventory.stock_snapshots ss WHERE snapshot_date=$1::date AND _branch_id=$2`, [date, branch])).rows[0];
        await client.query(`INSERT INTO audit.stock_order_events(event_type,reason,after_state) VALUES('capacity_stock_source_published','Isolated reviewed source fixture',$1::jsonb)`,
        [JSON.stringify({ branch_id: branch, snapshot_date: date, complete: true, coverage_contract: 'sunaar.stock.v1', distinct_tags: row.pieces,
            fingerprint: row.fingerprint, source_columns: { tag: '_tag_id', branch: '_branch_id', category: '_category' }, as_of: `${date}T10:00:00Z`, valid_until: `${date}T20:00:00Z` })]);
    };
    try {
        await client.query(`CREATE SCHEMA core;CREATE SCHEMA inventory;CREATE SCHEMA audit;
            CREATE TABLE core.branches(id integer PRIMARY KEY,code text,name text,is_active boolean,active_since date,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            INSERT INTO core.branches SELECT n,'B'||n,'Showroom '||n,TRUE,'2020-01-01'::date FROM generate_series(1,24)n;
            UPDATE core.branches SET active_since=NULL WHERE id=21;UPDATE core.branches SET active_since='2027-01-01' WHERE id=22;
            CREATE TABLE inventory.stock_snapshots(id bigserial PRIMARY KEY,snapshot_date date,_tag_id text,_branch_id integer,_branch_code text,_category text,_main_category text,
                "Product" text,"MFG_Type" text,"NW" text,"Carat" text,"Stock_Value" text,UNIQUE(snapshot_date,_tag_id,_branch_id));
            CREATE TABLE audit.stock_order_events(id bigserial PRIMARY KEY,event_type text,reason text,after_state jsonb);
            INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_branch_code,_category,_main_category,"Product","MFG_Type","NW","Carat","Stock_Value")
                SELECT '2026-09-13','SAME/TAG',n,'OLD'||n,'RING','gold-plain','RING','HAND','1.000000000001','0','9007199254740993.01'
                FROM generate_series(20,1,-1)n;`);
        await t.test('same tag in twenty showrooms survives fixed-page boundaries in deterministic branch order', async () => {
            /* Every fixed page the shared page size implies (two at 15: 15 + 5). With a
               page size of 20 or more this 20-showroom fixture fits on one page, so the
               boundary itself is only crossed at smaller sizes. */
            const pageCount = Math.ceil(20 / PAGINATION_PAGE_SIZE);
            const pages = [];
            for (let page = 1; page <= pageCount; page += 1) pages.push(await read({ page, perPage: 100 }));
            const [first] = pages, second = pages.at(-1);
            assert.equal(first.pagination.perPage, PAGINATION_PAGE_SIZE); assert.equal(first.total, 20);
            assert.equal(second.rows.length, 20 - (pageCount - 1) * PAGINATION_PAGE_SIZE, 'the last page holds the remainder');
            const rows = pages.flatMap((result) => result.rows);
            assert.ok(rows.every(row => row.snapshot_date === date), 'DATE remains the selected calendar date across the real JSON boundary');
            assert.deepEqual(rows.map(row => row._branch_id), Array.from({ length: 20 }, (_, i) => i + 1));
            assert.equal(new Set(rows.map(row => row.id)).size, 20);
            assert.equal(new Set(rows.map(row => JSON.stringify([row.snapshot_date, row._tag_id, row._branch_id]))).size, 20);
            assert.equal(first.sourceVersion, second.sourceVersion);
            assert.deepEqual((await read({ page: 1 })).rows.map(row => row.id), first.rows.map(row => row.id));
        });
        await t.test('nonempty observed aggregates remain exact while source completeness remains explicit', async () => {
            const result = await read({ branchId: '1' });
            assert.equal(result.metrics.netWeight, '1.000000000001'); assert.equal(result.metrics.stockValue, '9007199254740993.01');
            assert.equal(result.metrics.pieces, 1); assert.equal(result.coverage.complete, false);
        });
        await t.test('missing whole branch or filtered category never establishes zero measurements', async () => {
            for (const query of [{ branchId: '24' }, { branchId: '1', product: 'ABSENT' }]) {
                const result = await read(query); assert.equal(result.total, 0);
                assert.deepEqual(result.metrics, { pieces: null, netWeight: null, carat: null, stockValue: null });
            }
        });
        await t.test('complete empty branch certifies zero only with required fields', async () => {
            await prove(23); const empty = await read({ branchId: '23' });
            assert.equal(empty.coverage.complete, true);
            assert.deepEqual(empty.metrics, { pieces: 0, netWeight: '0', carat: '0', stockValue: '0' });
            await client.query('ALTER TABLE inventory.stock_snapshots DROP COLUMN "Carat"');
            const diamond = await read({ branchId: '23' }, admin, 'diamond');
            assert.equal(diamond.metrics.carat, null); assert.equal(diamond.metrics.pieces, 0);
            await client.query('ALTER TABLE inventory.stock_snapshots ADD COLUMN "Carat" text');
            await client.query('ALTER TABLE inventory.stock_snapshots DROP COLUMN "NW"');
            assert.equal((await read({ branchId: '23' })).metrics.netWeight, null);
            await client.query('ALTER TABLE inventory.stock_snapshots ADD COLUMN "NW" text');
            await client.query('ALTER TABLE inventory.stock_snapshots DROP COLUMN "Stock_Value"');
            assert.equal((await read({ branchId: '23' })).metrics.stockValue, null);
        });
        await t.test('registered, pre-opening and out-of-actor-scope reads retain no-data state', async () => {
            for (const branch of ['21', '22']) {
                const result = await read({ branchId: branch }); assert.equal(result.metrics.netWeight, null); assert.equal(result.metrics.pieces, null);
                assert.equal(result.coverage.expectedBranches, 0);
            }
            const result = await read({ branchId: '2' }, { role: 'manager', account_type: 'employee', sub: 2, branch_ids: [1] });
            assert.equal(result.rows.length, 0); assert.equal(result.branches, 0); assert.equal(result.metrics.stockValue, null);
        });
    } finally {
        await client.query('DROP SCHEMA IF EXISTS inventory CASCADE;DROP SCHEMA IF EXISTS core CASCADE;DROP SCHEMA IF EXISTS audit CASCADE');
        await client.end(); await pool.end();
    }
});
