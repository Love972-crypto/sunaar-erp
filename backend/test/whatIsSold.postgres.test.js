import crypto from 'node:crypto';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool as applicationPool } from '../src/config/db.js';
import {
    buildReplacementLine,
    buildWhatIsSoldMetadataQuery,
    buildWhatIsSoldReadyRowsQuery,
    buildWhatIsSoldRowsQuery,
    mapWhatIsSoldRow,
    previewWhatIsSoldCapacity,
    sendWhatIsSoldToVendors,
} from '../src/services/whatIsSold.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

/* Loopback only, sunaar_what_is_sold_test_* only, and still empty when the
 * suite starts. A refused send records its capacity rejection through the
 * application pool, so DB_* must name the same disposable database. */
const disposable = await requireDisposableUrl(
    'WHAT_IS_SOLD_TEST_URL',
    /^sunaar_what_is_sold_test_[a-z0-9_]+$/,
    { appPool: applicationPool },
);
after(async () => {
    await disposable.close().catch(() => {});
    await applicationPool.end().catch(() => {});
});

const addDaysYmd = (value, days) => {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day) + days * 86_400_000);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
};

const istDay = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);

const baseTableCount = async (client) => (await client.query(
    "SELECT COUNT(*)::int AS count FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') AND table_type='BASE TABLE'",
)).rows[0].count;

const ensureActionTableForTransaction = async (client) => {
    const exists = await client.query(`SELECT to_regclass('sales.replenishment_action_log') AS table_name`);
    if (!exists.rows[0]?.table_name) {
        /* Created only inside this test transaction and therefore removed by
         * ROLLBACK. It contains exactly the columns read by the eligibility CTE. */
        await client.query(`
            CREATE TABLE sales.replenishment_action_log (
            source_sale_date   DATE,
            source_branch_id   INTEGER,
            source_branch_code TEXT,
            source_invoice_no  TEXT,
            source_tag_id      TEXT,
            normalized_tag_id  TEXT,
            category           TEXT,
            product_name       TEXT,
            showroom_name      TEXT,
            vendor_name        TEXT,
            vendor_tag_id      TEXT,
            gross_weight       NUMERIC,
            net_weight         NUMERIC,
            diamond_carat      NUMERIC,
            age                INTEGER,
            age_in_ho          INTEGER,
            action_status      TEXT,
            order_reference    TEXT,
            skip_reason        TEXT,
            note               TEXT,
            actor_name         TEXT,
            actor_role         TEXT,
            acted_at           TIMESTAMPTZ,
            batch_id           UUID,
            portal_vendor_id   INTEGER,
            portal_vendor_name TEXT,
            vendor_order_id    INTEGER,
            vendor_order_no    TEXT,
            portal_sent_at     TIMESTAMPTZ,
            vendor_instructions TEXT,
            is_current         BOOLEAN
            )
        `);
        return;
    }

    /* An older local database may have the V1 table.  Transactional ALTERs
     * keep this integration test rollback-only while exercising the new SQL. */
    await client.query(`
        ALTER TABLE sales.replenishment_action_log
            ADD COLUMN IF NOT EXISTS source_branch_id   INTEGER,
            ADD COLUMN IF NOT EXISTS product_name       TEXT,
            ADD COLUMN IF NOT EXISTS portal_vendor_id   INTEGER,
            ADD COLUMN IF NOT EXISTS portal_vendor_name TEXT,
            ADD COLUMN IF NOT EXISTS vendor_order_id    INTEGER,
            ADD COLUMN IF NOT EXISTS vendor_order_no    TEXT,
            ADD COLUMN IF NOT EXISTS portal_sent_at     TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS vendor_instructions TEXT
    `);
};

const ensureVendorMappingTableForTransaction = async (client) => {
    const exists = await client.query(`SELECT to_regclass('vendors.source_vendor_mappings') AS table_name`);
    if (exists.rows[0]?.table_name) return;
    await client.query(`
        CREATE TABLE vendors.source_vendor_mappings (
            id                     BIGSERIAL PRIMARY KEY,
            source_system          VARCHAR(80) NOT NULL,
            raw_vendor_name        TEXT NOT NULL,
            normalized_vendor_name TEXT NOT NULL,
            vendor_id              INTEGER NOT NULL,
            is_active              BOOLEAN NOT NULL DEFAULT TRUE
        )
    `);
};

const ensureVendorOrderColumnsForTransaction = (client) => client.query(`
    ALTER TABLE IF EXISTS vendors.orders
        ADD COLUMN IF NOT EXISTS vendor_instructions TEXT
`);

test('PostgreSQL eligibility CTE handles returns, resales, duplicates, and inclusive age bounds', {
    skip: disposable.skip,
}, async (t) => {
    const client = await disposable.pool.connect();

    let began = false;
    try {
        if (await baseTableCount(client)) { t.skip('Fixture database is not empty; no data was changed.'); return; }
        await client.query('BEGIN');
        began = true;
        await client.query(`CREATE SCHEMA core;CREATE SCHEMA sales;CREATE SCHEMA vendors;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,name TEXT,location TEXT,is_active BOOLEAN,active_since DATE,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            CREATE TABLE sales.transactions(id BIGSERIAL,sale_date DATE,code TEXT,invno TEXT,tagid TEXT,qty NUMERIC,_main_category TEXT,
                cat TEXT,vendorname TEXT,vendortagno TEXT,gw NUMERIC,nw NUMERIC,dmdwt NUMERIC,age INTEGER,age_in_ho INTEGER,
                _branch_id INTEGER,synced_at TIMESTAMPTZ DEFAULT NOW()) PARTITION BY RANGE(sale_date);
            CREATE TABLE sales.transactions_fixture PARTITION OF sales.transactions FOR VALUES FROM ('2026-09-01') TO ('2026-10-01');
            CREATE TABLE vendors.accounts(id SERIAL PRIMARY KEY,vendor_name TEXT,contact_person TEXT,email TEXT,mobile TEXT,password_hash TEXT,is_active BOOLEAN);
            CREATE TABLE vendors.orders(id SERIAL PRIMARY KEY,order_no TEXT,status TEXT,vendor_instructions TEXT,
                manager_remarks TEXT,vendor_remarks TEXT,sent_at TIMESTAMPTZ,confirmed_at TIMESTAMPTZ,
                rejected_at TIMESTAMPTZ,cancelled_at TIMESTAMPTZ,completed_at TIMESTAMPTZ,
                dispatched_at TIMESTAMPTZ,dispatch_reference TEXT,
                -- the production CHECK (vendors-schema.sql): a dispatched order records both
                CONSTRAINT vendors_orders_dispatch_recorded_check
                    CHECK ((dispatch_reference IS NULL OR BTRIM(dispatch_reference) <> '')
                       AND (status <> 'dispatched' OR (dispatched_at IS NOT NULL AND dispatch_reference IS NOT NULL))));
            -- the columns the list reads of vendors.order_items and its (order_id, source_line_key) index (vendors-schema.sql)
            CREATE TABLE vendors.order_items(id SERIAL PRIMARY KEY, order_id INTEGER NOT NULL, source_line_key TEXT);
            CREATE UNIQUE INDEX idx_voi_order_source_line ON vendors.order_items (order_id, source_line_key) WHERE source_line_key IS NOT NULL;
            -- the columns the list reads of 2026_10_04_what_is_sold_photos.sql (its own BEGIN/COMMIT cannot run in this transaction)
            CREATE TABLE sales.what_is_sold_photos(id BIGSERIAL PRIMARY KEY, source_line_key TEXT NOT NULL, sale_date DATE,
                branch_code TEXT, invoice_no TEXT, normalized_tag_id TEXT, file_data BYTEA NOT NULL, mime_type TEXT NOT NULL,
                file_size_bytes INTEGER NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);
        `);
        await ensureActionTableForTransaction(client);
        await ensureVendorMappingTableForTransaction(client);
        await ensureVendorOrderColumnsForTransaction(client);

        const monthStart = '2026-09-01'; // Owned synthetic partition only.

        const d0 = addDaysYmd(monthStart, 5);
        const d1 = addDaysYmd(monthStart, 6);
        const d2 = addDaysYmd(monthStart, 7);
        const prefix = `WIS_${crypto.randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`;
        const branch = `${prefix}_BR`;
        const branch2 = `${prefix}_BR2`;
        const vendor = `${prefix}_VENDOR`;
        const tag = (suffix) => `${prefix}_${suffix}`;
        /* extra: vendorTag (default one per suffix), code, branchId (a mapped showroom makes a piece Ready). */
        const saleRow = (suffix, date, qty, category, age, ageInHo, invoiceSuffix, tagOverride = null, extra = {}) => ({
            saleDate: date,
            code: extra.code || branch,
            invoice: `${prefix}_${invoiceSuffix}`,
            tagId: tagOverride || tag(suffix),
            qty,
            category,
            productName: `${category === 'pjws' ? 'PJWS' : 'DIAMOND'} ${suffix}`,
            vendor,
            vendorTag: extra.vendorTag ?? `${prefix}_VT_${suffix}`,
            grossWeight: 12.5,
            netWeight: 11.25,
            diamondCarat: category === 'diamond-jewellery' ? 0.75 : 0,
            age,
            ageInHo,
            branchId: extra.branchId ?? null,
        });
        /* Owner decision 18-Oct-2026: one showroom's pieces of one vendor tag id are one row. */
        const grouped = `${prefix}_VT_GROUPED`;
        const mixed = `${prefix}_VT_MIXED`;
        const returned = `${prefix}_VT_RETURNED`;
        const lined = `${prefix}_VT_LINED`;
        const twin = `${prefix}_VT_TWIN`;

        const exactAccount = await client.query(`
            INSERT INTO vendors.accounts
                (vendor_name, contact_person, email, mobile, password_hash, is_active)
            VALUES ($1, 'Rollback Test', $2, $3, 'rollback-only', TRUE)
            RETURNING id, vendor_name
        `, [
            vendor,
            `${prefix.toLowerCase()}@example.test`,
            `9${prefix.replace(/\D/g, '').padEnd(18, '0').slice(0, 18)}`,
        ]);

        const rows = [
            saleRow('D0', d0, 1, 'diamond-jewellery', 0, 0, 'D0'),
            saleRow('D90', d0, 1, 'diamond-jewellery', 90, 90, 'D90'),
            saleRow('D_AGE_91', d0, 1, 'diamond-jewellery', 91, 90, 'DAGE91'),
            saleRow('D_HO_91', d0, 1, 'diamond-jewellery', 90, 91, 'DHO91'),
            saleRow('D_NEG', d0, 1, 'diamond-jewellery', -1, 10, 'DNEG'),
            saleRow('D_NULL', d0, 1, 'diamond-jewellery', null, 10, 'DNULL'),
            saleRow('P0', d0, 1, 'pjws', 0, 0, 'P0'),
            saleRow('P120', d0, 1, 'pjws', 120, 120, 'P120'),
            saleRow('P_AGE_121', d0, 1, 'pjws', 121, 120, 'PAGE121'),
            saleRow('P_HO_121', d0, 1, 'pjws', 120, 121, 'PHO121'),

            saleRow('SALE_RETURN', d0, 1, 'diamond-jewellery', 10, 10, 'SR_S'),
            saleRow('SALE_RETURN', d1, -1, 'diamond-jewellery', 10, 10, 'SR_R'),

            saleRow('NET_ZERO', d0, 1, 'diamond-jewellery', 10, 10, 'NZ_S'),
            saleRow('NET_ZERO', d0, -1, 'diamond-jewellery', 10, 10, 'NZ_R'),

            saleRow('RESALE', d0, 1, 'diamond-jewellery', 10, 10, 'RS_S', tag('resale')),
            saleRow('RESALE', d1, -1, 'diamond-jewellery', 10, 10, 'RS_R', tag('RESALE')),
            saleRow('RESALE', d2, 1, 'diamond-jewellery', 10, 10, 'RS_S2', tag('RESALE')),

            saleRow('DUP', d0, 1, 'diamond-jewellery', 10, 10, 'DUP_A', tag('dup')),
            saleRow('DUP', d0, 1, 'diamond-jewellery', 10, 10, 'DUP_B', tag('DUP')),

            saleRow('DISPATCHED', d0, 1, 'pjws', 10, 10, 'DSP'),

            /* Three Ready pieces of one design at one showroom (one spelled
               in lower case with spaces), one more at a second showroom. */
            saleRow('GROUP_A1', d0, 1, 'pjws', 10, 10, 'GA1', null, { vendorTag: grouped, branchId: 1 }),
            saleRow('GROUP_A2', d0, 1, 'pjws', 10, 10, 'GA2', null, { vendorTag: ` ${grouped.toLowerCase()} `, branchId: 1 }),
            saleRow('GROUP_A3', d1, 1, 'pjws', 10, 10, 'GA3', null, { vendorTag: grouped, branchId: 1 }),
            saleRow('GROUP_B1', d0, 1, 'pjws', 10, 10, 'GB1', null, { vendorTag: grouped, branchId: 2, code: branch2 }),
            /* No vendor tag id: never grouped. */
            saleRow('EMPTY1', d0, 1, 'pjws', 10, 10, 'E1', null, { vendorTag: '' }),
            saleRow('EMPTY2', d0, 1, 'pjws', 10, 10, 'E2', null, { vendorTag: '' }),
            /* One tag id, one piece ordered and one pending: two rows. */
            saleRow('MIXED_P', d0, 1, 'pjws', 10, 10, 'MP', null, { vendorTag: mixed }),
            saleRow('MIXED_O', d0, 1, 'pjws', 10, 10, 'MO', null, { vendorTag: mixed }),
            /* Review 19-Oct-2026. RET_A and RET_B went out in one order the
               vendor rejected; RET_A was then returned. */
            saleRow('RET_A', d0, 1, 'pjws', 10, 10, 'RA', null, { vendorTag: returned }),
            saleRow('RET_A', d1, -1, 'pjws', 10, 10, 'RA_R', null, { vendorTag: returned }),
            saleRow('RET_B', d0, 1, 'pjws', 10, 10, 'RB', null, { vendorTag: returned }),
            /* LINE_A and LINE_B went out together; LINE_B is the order's line. */
            saleRow('LINE_A', d0, 1, 'pjws', 10, 10, 'LA', null, { vendorTag: lined }),
            saleRow('LINE_B', d0, 1, 'pjws', 10, 10, 'LB', null, { vendorTag: lined }),
            /* Two codes of one branch: one row, as one order. */
            saleRow('TWIN_A', d0, 1, 'pjws', 10, 10, 'TA', null, { vendorTag: twin, branchId: 3 }),
            saleRow('TWIN_B', d0, 1, 'pjws', 10, 10, 'TB', null, { vendorTag: twin, branchId: 3, code: `${prefix}_BRX` }),
        ];

        const insertColumns = [
            'sale_date', 'code', 'invno', 'tagid', 'qty', '_main_category',
            'cat', 'vendorname', 'vendortagno', 'gw', 'nw', 'dmdwt', 'age', 'age_in_ho', '_branch_id',
        ];
        const params = [];
        const values = rows.map((row, rowIndex) => {
            const offset = rowIndex * insertColumns.length;
            params.push(
                row.saleDate, row.code, row.invoice, row.tagId, row.qty, row.category,
                row.productName, row.vendor, row.vendorTag, row.grossWeight, row.netWeight,
                row.diamondCarat, row.age, row.ageInHo, row.branchId,
            );
            return `(${insertColumns.map((_, columnIndex) => `$${offset + columnIndex + 1}`).join(', ')})`;
        });
        await client.query(`
            INSERT INTO sales.transactions (${insertColumns.join(', ')})
            VALUES ${values.join(', ')}
        `, params);

        /* A reopened Pending row must use current sales values, not the old
         * immutable action snapshot that was retained for history. */
        await client.query(`
            INSERT INTO sales.replenishment_action_log
                (batch_id, source_sale_date, source_branch_id, source_branch_code,
                 source_invoice_no, source_tag_id, normalized_tag_id, category,
                 product_name, showroom_name, vendor_name, vendor_tag_id,
                 gross_weight, net_weight, diamond_carat, age, age_in_ho,
                 action_status, actor_role, is_current)
            VALUES ($1, $2, 999, $3, $4, $5, $6, 'diamond-jewellery',
                    'OLD SNAPSHOT PRODUCT', 'OLD SNAPSHOT SHOWROOM', 'OLD SNAPSHOT VENDOR',
                    'OLD-SNAPSHOT-CODE', 99, 98, 9, 1, 1, 'pending', 'test', TRUE)
        `, [
            crypto.randomUUID(), d0, branch, `${prefix}_D0`, tag('D0'), tag('D0'),
        ]);

        /* A return discovered later by re-sync can net the original sale date
         * to zero after the replacement was already ordered. The closed
         * snapshot must stay visible with Attention. */
        await client.query(`
            INSERT INTO sales.replenishment_action_log
                (batch_id, source_sale_date, source_branch_code,
                 source_invoice_no, source_tag_id, normalized_tag_id, category,
                 product_name, showroom_name, vendor_name, vendor_tag_id,
                 gross_weight, net_weight, diamond_carat, age, age_in_ho,
                 action_status, actor_role, is_current)
            VALUES ($1, $2, $3, $4, $5, $6, 'diamond-jewellery',
                    'DIAMOND NET ZERO', $3, $7, $8,
                    12.5, 11.25, 0.75, 10, 10, 'ordered', 'test', TRUE)
        `, [
            crypto.randomUUID(), d0, branch, `${prefix}_NZ_S`, tag('NET_ZERO'),
            tag('NET_ZERO'), vendor, `${prefix}_VT_NET_ZERO`,
        ]);

        /* Owner decision (seventh batch): a replacement order the vendor has
         * dispatched is in transit. It must read 'dispatched', never fall
         * through to 'blocked'. */
        const dispatchedOrder = await client.query(`
            INSERT INTO vendors.orders (order_no, status, sent_at, confirmed_at, dispatched_at, dispatch_reference)
            VALUES ($1, 'dispatched', NOW() - INTERVAL '3 days', NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 day', 'AWB-W5-02')
            RETURNING id
        `, [`${prefix}_VO_DSP`]);
        await client.query(`
            INSERT INTO sales.replenishment_action_log
                (batch_id, source_sale_date, source_branch_code,
                 source_invoice_no, source_tag_id, normalized_tag_id, category,
                 product_name, showroom_name, vendor_name, vendor_tag_id,
                 gross_weight, net_weight, diamond_carat, age, age_in_ho,
                 action_status, actor_role, is_current, vendor_order_id, vendor_order_no)
            VALUES ($1, $2, $3, $4, $5, $6, 'pjws',
                    'PJWS DISPATCHED', $3, $7, $8,
                    12.5, 11.25, 0, 10, 10, 'ordered', 'test', TRUE, $9, $10)
        `, [
            crypto.randomUUID(), d0, branch, `${prefix}_DSP`, tag('DISPATCHED'),
            tag('DISPATCHED'), vendor, `${prefix}_VT_DISPATCHED`,
            dispatchedOrder.rows[0].id, `${prefix}_VO_DSP`,
        ]);

        /* MIXED_O was ordered by hand (no portal order); MIXED_P is still pending. */
        await client.query(`
            INSERT INTO sales.replenishment_action_log
                (batch_id, source_sale_date, source_branch_code,
                 source_invoice_no, source_tag_id, normalized_tag_id, category,
                 product_name, showroom_name, vendor_name, vendor_tag_id,
                 gross_weight, net_weight, diamond_carat, age, age_in_ho,
                 action_status, actor_role, is_current)
            VALUES ($1, $2, $3, $4, $5, $5, 'pjws', 'PJWS MIXED_O', $3, $6, $7,
                    12.5, 11.25, 0, 10, 10, 'ordered', 'test', TRUE)
        `, [crypto.randomUUID(), d0, branch, `${prefix}_MO`, tag('MIXED_O'), vendor, mixed]);

        const portalOrder = async (status, suffix) => (await client.query(`
            INSERT INTO vendors.orders (order_no, status, sent_at, rejected_at)
            VALUES ($1, $2, NOW() - INTERVAL '2 days', CASE WHEN $2 = 'rejected_by_vendor' THEN NOW() END)
            RETURNING id
        `, [`${prefix}_VO_${suffix}`, status])).rows[0].id;
        const orderedIn = (orderId, suffix, invoiceSuffix, vendorTag) => client.query(`
            INSERT INTO sales.replenishment_action_log
                (batch_id, source_sale_date, source_branch_code,
                 source_invoice_no, source_tag_id, normalized_tag_id, category,
                 product_name, showroom_name, vendor_name, vendor_tag_id,
                 gross_weight, net_weight, diamond_carat, age, age_in_ho,
                 action_status, actor_role, is_current, vendor_order_id, vendor_order_no)
            VALUES ($1, $2, $3, $4, $5, $5, 'pjws', $6, $3, $7, $8,
                    12.5, 11.25, 0, 10, 10, 'ordered', 'test', TRUE, $9, $10)
        `, [crypto.randomUUID(), d0, branch, `${prefix}_${invoiceSuffix}`, tag(suffix), `PJWS ${suffix}`, vendor, vendorTag,
            orderId, `${prefix}_VO`]);
        const rejectedOrder = await portalOrder('rejected_by_vendor', 'RET');
        await orderedIn(rejectedOrder, 'RET_A', 'RA', returned);
        await orderedIn(rejectedOrder, 'RET_B', 'RB', returned);
        const linedOrder = await portalOrder('sent_to_vendor', 'LINE');
        await orderedIn(linedOrder, 'LINE_A', 'LA', lined);
        await orderedIn(linedOrder, 'LINE_B', 'LB', lined);
        await client.query('INSERT INTO vendors.order_items(order_id, source_line_key) VALUES ($1, $2)', [linedOrder, buildReplacementLine({
            source_sale_date: d0, branch_code: branch, invoice_no: `${prefix}_LB`, normalized_tag_id: tag('LINE_B'),
        }).sourceLineKey]);

        /* A photo of GROUP_A3 under the key a send stores (buildReplacementLine):
           the photo rule makes it its design's representative. */
        const photoKey = buildReplacementLine({
            source_sale_date: d1, branch_code: branch, invoice_no: `${prefix}_GA3`, normalized_tag_id: tag('GROUP_A3'),
        }).sourceLineKey;
        await client.query(`INSERT INTO sales.what_is_sold_photos(source_line_key, sale_date, branch_code, invoice_no,
                normalized_tag_id, file_data, mime_type, file_size_bytes)
            VALUES ($1, $2::date, $3, $4, $5, '\\x00'::bytea, 'image/webp', 1)`,
        [photoKey, d1, branch, `${prefix}_GA3`, tag('GROUP_A3')]);

        const filters = {
            from: d0,
            to: d2,
            category: null,
            branch,
            vendor,
            q: prefix,
            status: 'all',
            sortBy: 'vendor',
            page: 1,
            perPage: 100,
        };
        const query = buildWhatIsSoldRowsQuery(filters, { paginate: false });
        const result = await client.query(query.text, query.params);
        const normalizedTags = result.rows.map((row) => row.tag_id.toUpperCase());

        /* One row per design: a row is its representative piece. */
        assert.deepEqual(new Set(normalizedTags), new Set([
            tag('D0'), tag('D90'), tag('P0'), tag('P120'), tag('RESALE'), tag('DUP'), tag('NET_ZERO'),
            tag('DISPATCHED'), tag('GROUP_A3'), tag('EMPTY1'), tag('EMPTY2'), tag('MIXED_P'), tag('MIXED_O'),
            tag('RET_B'), tag('LINE_B'), tag('TWIN_A'),
        ]));
        assert.equal(result.rows.length, 16);
        assert.equal(normalizedTags.filter((value) => value === tag('DUP')).length, 1);
        assert.equal(normalizedTags.includes(tag('SALE_RETURN')), false);
        const sameDayReturn = result.rows.find((row) => row.tag_id.toUpperCase() === tag('NET_ZERO'));
        assert.equal(sameDayReturn.attention, true);
        assert.equal(sameDayReturn.attention_reason, 'Returned after order');
        assert.equal(normalizedTags.includes(tag('D_AGE_91')), false);
        assert.equal(normalizedTags.includes(tag('D_HO_91')), false);
        assert.equal(normalizedTags.includes(tag('P_AGE_121')), false);
        assert.equal(normalizedTags.includes(tag('P_HO_121')), false);
        assert.equal(normalizedTags.includes(tag('D_NEG')), false);
        assert.equal(normalizedTags.includes(tag('D_NULL')), false);

        const resale = result.rows.find((row) => row.tag_id.toUpperCase() === tag('RESALE'));
        assert.equal(resale.source_sale_date, d2);
        assert.equal(resale.product_name, 'DIAMOND RESALE');
        const duplicate = result.rows.find((row) => row.tag_id.toUpperCase() === tag('DUP'));
        assert.equal(duplicate.invoice_no, `${prefix}_DUP_A`);
        const reopened = result.rows.find((row) => row.tag_id.toUpperCase() === tag('D0'));
        assert.equal(reopened.product_name, 'DIAMOND D0');
        assert.equal(reopened.vendor_name, vendor);
        assert.equal(reopened.vendor_tag_id, `${prefix}_VT_D0`);
        assert.equal(Number(reopened.net_weight), 11.25);
        assert.equal(reopened.branch_id, null);
        /* Owner decision 4-Oct-2026: the one active account of exactly this
           name is the recipient; the piece is still blocked, by its showroom. */
        assert.equal(Number(reopened.portal_vendor_id), Number(exactAccount.rows[0].id), 'exact name resolves the portal recipient');
        assert.equal(Number(reopened.suggested_portal_vendor_id), Number(exactAccount.rows[0].id));
        assert.equal(reopened.suggested_portal_vendor_name, vendor);
        assert.equal(reopened.mapping_source, 'exact_name');
        assert.equal(reopened.queue_status, 'blocked');
        assert.equal(reopened.ready_to_send, false);
        assert.equal(reopened.block_reason_code, 'MISSING_BRANCH_MAPPING');

        const dispatched = result.rows.find((row) => row.tag_id.toUpperCase() === tag('DISPATCHED'));
        assert.equal(dispatched.portal_order_status, 'dispatched');
        assert.equal(dispatched.queue_status, 'dispatched', 'a dispatched replacement order is in transit, not blocked');
        assert.equal(dispatched.attention, false, 'dispatched is not an attention case');
        assert.equal(dispatched.portal_dispatch_reference, 'AWB-W5-02');
        assert.ok(dispatched.portal_dispatched_at);

        const dispatchedOnly = buildWhatIsSoldRowsQuery({ ...filters, status: 'dispatched' }, { paginate: false });
        const dispatchedRows = await client.query(dispatchedOnly.text, dispatchedOnly.params);
        assert.deepEqual(dispatchedRows.rows.map((row) => row.tag_id.toUpperCase()), [tag('DISPATCHED')]);

        /* Owner decision 18-Oct-2026: unique vendor tag id. */
        const mapped = result.rows.map(mapWhatIsSoldRow);
        const pieceTags = (row) => row.pieceKeys.map((key) => key.tagId.toUpperCase());
        const design = mapped.find((row) => row.tagId.toUpperCase() === tag('GROUP_A3'));
        assert.deepEqual(pieceTags(design), [tag('GROUP_A3'), tag('GROUP_A1'), tag('GROUP_A2')],
            'Ready with a photo first, then the earliest sale date and invoice; the second showroom is not in it');
        assert.equal(design.pieceCount, 3);
        assert.equal(design.readyToSend, true);
        assert.deepEqual(design.sourceKey, design.pieceKeys[0]);
        for (const empty of ['EMPTY1', 'EMPTY2']) {
            const row = mapped.find((entry) => entry.tagId.toUpperCase() === tag(empty));
            assert.deepEqual(pieceTags(row), [tag(empty)], `${empty}: a piece with no vendor tag id is never grouped`);
            assert.equal(row.blockReasonCode, 'MISSING_VENDOR_PRODUCT_CODE');
        }
        assert.deepEqual(pieceTags(mapped.find((row) => row.tagId.toUpperCase() === tag('MIXED_P'))), [tag('MIXED_P')]);
        const handOrdered = mapped.find((row) => row.tagId.toUpperCase() === tag('MIXED_O'));
        assert.deepEqual([pieceTags(handOrdered), handOrdered.queueStatus], [[tag('MIXED_O')], 'manual_ordered']);
        /* Review 19-Oct-2026: a returned piece never represents its design, so
           the rejected row stays eligible and can be reopened. */
        const rejected = mapped.find((row) => row.vendorTagId === returned);
        assert.deepEqual([rejected.tagId.toUpperCase(), pieceTags(rejected), rejected.queueStatus, rejected.currentEligible, rejected.attention],
            [tag('RET_B'), [tag('RET_B'), tag('RET_A')], 'rejected', true, true]);
        /* A sent row stays on its order's line piece, though LINE_A has the earlier invoice. */
        const sent = mapped.find((row) => row.vendorTagId === lined);
        assert.deepEqual([sent.tagId.toUpperCase(), pieceTags(sent), sent.queueStatus], [tag('LINE_B'), [tag('LINE_B'), tag('LINE_A')], 'sent']);
        /* Two codes of branch 3 are one row; the showroom filter keeps it whole. */
        const twins = mapped.find((row) => row.vendorTagId === twin);
        assert.deepEqual([twins.tagId.toUpperCase(), pieceTags(twins), twins.readyToSend], [tag('TWIN_A'), [tag('TWIN_A'), tag('TWIN_B')], true]);
        assert.deepEqual(twins.pieceKeys.map((key) => key.branchCode), [branch, `${prefix}_BRX`]);

        const bothShowrooms = buildWhatIsSoldRowsQuery({ ...filters, branch: null }, { paginate: false });
        const designRows = (await client.query(bothShowrooms.text, bothShowrooms.params)).rows
            .map(mapWhatIsSoldRow).filter((row) => row.vendorTagId.trim().toUpperCase() === grouped);
        assert.deepEqual(designRows.map((row) => [row.branchCode, row.pieceCount]).sort(), [[branch, 3], [branch2, 1]],
            'one design sold at two showrooms is a row in each');

        const pages = [];
        for (let page = 1; page <= 4; page += 1) {
            const pageQuery = buildWhatIsSoldRowsQuery({ ...filters, perPage: 5, page });
            pages.push((await client.query(pageQuery.text, pageQuery.params)).rows);
        }
        assert.deepEqual(pages.map((rows) => rows.length), [5, 5, 5, 1], 'pages count rows (designs), not pieces');
        assert.deepEqual(pages.flat().map((row) => `${row.source_sale_date}|${row.invoice_no}|${row.tag_id}`),
            result.rows.map((row) => `${row.source_sale_date}|${row.invoice_no}|${row.tag_id}`), 'no row twice, none skipped');

        const readyQuery = buildWhatIsSoldReadyRowsQuery({ ...filters, status: 'skipped', page: 2 });
        const readyRows = (await client.query(readyQuery.text, readyQuery.params)).rows;
        assert.deepEqual(readyRows.map((row) => [row.tag_id.toUpperCase(), row.ready_total, row.piece_count]),
            [[tag('GROUP_A3'), 2, 3], [tag('TWIN_A'), 2, 2]], 'every Ready row of the filters, whatever the status and page');
        const oneVendor = async (portalVendorId) => {
            const vendorQuery = buildWhatIsSoldReadyRowsQuery({ ...filters, portalVendorId });
            return (await client.query(vendorQuery.text, vendorQuery.params)).rows.map((row) => [row.tag_id.toUpperCase(), row.ready_total]);
        };
        assert.deepEqual(await oneVendor(Number(exactAccount.rows[0].id)), [[tag('GROUP_A3'), 2], [tag('TWIN_A'), 2]]);
        assert.deepEqual(await oneVendor(Number(exactAccount.rows[0].id) + 1000), [], 'another portal vendor has no Ready row here');

        const metadataQuery = buildWhatIsSoldMetadataQuery(filters);
        const metadata = await client.query(metadataQuery.text, metadataQuery.params);
        assert.equal(metadata.rows[0].eligible_count, 15,
            'the returned-after-order snapshot remains visible but is no longer currently eligible; RET_B keeps its row eligible');
        assert.equal(metadata.rows[0].filtered_count, 16);
        assert.equal(metadata.rows[0].ready_count, 2, 'three Ready pieces of one design are one Ready row');
        assert.equal(metadata.rows[0].rejected_count, 1);
        assert.equal(metadata.rows[0].sent_count, 1);
        assert.equal(metadata.rows[0].manual_ordered_count, 2, 'MIXED_O and the NET_ZERO snapshot have no portal order');
        assert.equal(metadata.rows[0].dispatched_count, 1);
        assert.equal(metadata.rows[0].blocked_count, result.rows.filter((row) => row.queue_status === 'blocked').length,
            'the dispatched order is not counted as blocked');
        assert.ok(Array.isArray(metadata.rows[0].portal_vendors));
    } finally {
        if (began) await client.query('ROLLBACK').catch(() => {});
        if (began) {
            assert.equal(await baseTableCount(client), 0, 'rollback must remove the owned fixture schema and every synthetic row');
        }
        client.release();
    }
});

/* W4-06. A committed fixture: the preview and the send open their own
 * connections, so they cannot see an uncommitted one. Every owned schema is
 * dropped afterwards and the database must be empty again. */
const OWNED_SCHEMAS = ['core', 'sales', 'vendors', 'inventory', 'audit'];

test('PostgreSQL send preview reports norm figures as information and persists nothing; the send is not limited by the norm', {
    skip: disposable.skip,
    timeout: 90_000,
}, async () => {
    const db = disposable.pool;
    assert.equal(await baseTableCount(db), 0, 'the preview fixture needs an empty database');
    let created = false;
    try {
        created = true;
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA sales; CREATE SCHEMA vendors; CREATE SCHEMA inventory; CREATE SCHEMA audit;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT, name TEXT, location TEXT, is_active BOOLEAN, active_since DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            CREATE TABLE inventory.stock_norm_products(id INTEGER PRIMARY KEY, name TEXT, main_category TEXT, norm_type TEXT, is_active BOOLEAN);
            CREATE TABLE inventory.stock_norm_slabs(id INTEGER PRIMARY KEY, product_id INTEGER, min_weight NUMERIC(12,3), max_weight NUMERIC(12,3));
            CREATE TABLE inventory.stock_norm_values(id SERIAL PRIMARY KEY, slab_id INTEGER, branch_id INTEGER, norm_pcs INTEGER, UNIQUE(slab_id, branch_id));
            CREATE TABLE inventory.stock_snapshots(id BIGSERIAL PRIMARY KEY, snapshot_date DATE, _tag_id TEXT, _branch_id INTEGER, _main_category TEXT, "Product" TEXT, "NW" TEXT, "Carat" TEXT);
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY, vendor_name TEXT, is_active BOOLEAN, main_categories TEXT[] NOT NULL DEFAULT ARRAY[]::text[]);
            CREATE TABLE vendors.products(id INTEGER PRIMARY KEY, vendor_id INTEGER);
            CREATE TABLE vendors.orders(id SERIAL PRIMARY KEY, order_no TEXT UNIQUE, vendor_id INTEGER, branch_id INTEGER,
                order_type TEXT NOT NULL DEFAULT 'catalog', source_batch_id UUID, status TEXT, submitted_at TIMESTAMPTZ,
                vendor_instructions TEXT, manager_remarks TEXT, vendor_remarks TEXT, created_by_type TEXT, created_by_id INTEGER,
                sent_at TIMESTAMPTZ, confirmed_at TIMESTAMPTZ, rejected_at TIMESTAMPTZ, cancelled_at TIMESTAMPTZ, completed_at TIMESTAMPTZ,
                dispatched_at TIMESTAMPTZ, dispatch_reference TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            CREATE TABLE vendors.order_items(id SERIAL PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES vendors.orders(id), product_id INTEGER,
                source_line_key TEXT, quantity INTEGER, snapshot_name TEXT, snapshot_vendor_tag_id TEXT, snapshot_master_category TEXT,
                snapshot_gross_weight NUMERIC(12,3), snapshot_net_weight NUMERIC(12,3), snapshot_diamond_carat NUMERIC(12,3),
                snapshot_primary_photo TEXT, added_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            CREATE TABLE vendors.order_status_history(id BIGSERIAL PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES vendors.orders(id),
                from_status TEXT, to_status TEXT NOT NULL, actor_type TEXT NOT NULL, actor_id INTEGER, actor_name TEXT, remarks TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            CREATE TABLE vendors.source_vendor_mappings(id BIGSERIAL PRIMARY KEY, source_system TEXT NOT NULL, raw_vendor_name TEXT NOT NULL,
                normalized_vendor_name TEXT NOT NULL, vendor_id INTEGER NOT NULL, is_active BOOLEAN NOT NULL DEFAULT TRUE,
                UNIQUE(source_system, normalized_vendor_name));
            CREATE TABLE sales.transactions(id BIGSERIAL PRIMARY KEY, sale_date DATE, code TEXT, invno TEXT, tagid TEXT, qty NUMERIC,
                _main_category TEXT, cat TEXT, vendorname TEXT, vendortagno TEXT, gw NUMERIC, nw NUMERIC, dmdwt NUMERIC,
                age INTEGER, age_in_ho INTEGER, _branch_id INTEGER, synced_at TIMESTAMPTZ DEFAULT NOW());
            CREATE TABLE sales.sync_log(id BIGSERIAL PRIMARY KEY, month_key TEXT, target_date DATE, sync_kind TEXT, source TEXT,
                status TEXT, started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ);
            CREATE TABLE sales.replenishment_action_log(id BIGSERIAL PRIMARY KEY, batch_id UUID, source_sale_date DATE, source_branch_id INTEGER,
                source_branch_code TEXT, source_invoice_no TEXT, source_tag_id TEXT, normalized_tag_id TEXT, category TEXT, product_name TEXT,
                showroom_name TEXT, vendor_name TEXT, vendor_tag_id TEXT, gross_weight NUMERIC, net_weight NUMERIC, diamond_carat NUMERIC,
                age INTEGER, age_in_ho INTEGER, action_status TEXT, order_reference TEXT, skip_reason TEXT, note TEXT,
                portal_vendor_id INTEGER, portal_vendor_name TEXT, vendor_order_id INTEGER, vendor_order_no TEXT, portal_sent_at TIMESTAMPTZ,
                vendor_instructions TEXT, actor_account_type TEXT, actor_id TEXT, actor_name TEXT, actor_role TEXT,
                acted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), is_current BOOLEAN);`);
        // The approved capacity tables, gates and triggers, exactly as migrated.
        await db.query(await readFile(new URL('../db/migrations/2026_09_13_order_capacity.sql', import.meta.url), 'utf8'));

        const yesterday = addDaysYmd(istDay(new Date()), -1);
        const asOf = new Date(Date.now() - 5000);
        const snapshotDate = istDay(asOf);
        await db.query(`INSERT INTO core.branches VALUES (1, 'W06', 'W4-06 Fixture Showroom', 'Fixture', TRUE, '2020-01-01');
            INSERT INTO vendors.accounts(id, vendor_name, is_active) VALUES (7, 'W06 Portal Vendor A', TRUE), (8, 'W06 Portal Vendor B', TRUE);
            INSERT INTO vendors.source_vendor_mappings(source_system, raw_vendor_name, normalized_vendor_name, vendor_id)
                VALUES ('sales.transactions', 'W06 Source A', 'W06 SOURCE A', 7), ('sales.transactions', 'W06 Source B', 'W06 SOURCE B', 8);
            INSERT INTO inventory.stock_norm_products VALUES (11, 'BANGLE', 'pjws', 'product', TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES (12, 11, 0, 50);
            INSERT INTO inventory.stock_norm_values(slab_id, branch_id, norm_pcs) VALUES (12, 1, 10);
            INSERT INTO inventory.vendor_product_norm_mappings(vendor_id, replacement_product_code, norm_product_id, reviewed_by_type, reviewed_by_id, review_reason)
                VALUES (7, 'W06-A1', 11, 'admin', 1, 'Isolated fixture'), (7, 'W06-A2', 11, 'admin', 1, 'Isolated fixture'),
                       (8, 'W06-B1', 11, 'admin', 1, 'Isolated fixture');`);
        // Seven stock tags in the scope. Stock rows go in before the proof: a stock insert invalidates proof.
        await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date, _tag_id, _branch_id, _main_category, "Product", "NW")
            SELECT $1::date, 'W06-STOCK-' || n, 1, 'pjws', 'BANGLE', '10' FROM generate_series(1, 7) n`, [snapshotDate]);
        await db.query(`INSERT INTO inventory.order_capacity_scopes(id, branch_id, norm_product_id, norm_slab_id, measurement_basis, min_weight, max_weight,
                upper_inclusive, stock_product_column, stock_product_value, stock_measurement_column, stock_category_value,
                reviewed_by_type, reviewed_by_id, review_reason, stock_state, stock_pcs, stock_snapshot_date, stock_as_of, stock_valid_until,
                stock_source_reference, stock_snapshot_fingerprint)
            VALUES (10, 1, 11, 12, 'net_weight_g', 0, 50, TRUE, 'Product', 'BANGLE', 'NW', 'pjws', 'admin', 1, 'Isolated fixture',
                'complete', 7, $1::date, $2, $3, 'w4-06-isolated-proof', 'w4-06-fixture')`,
        [snapshotDate, asOf.toISOString(), new Date(Date.now() + 3_600_000).toISOString()]);
        // One incoming piece is already committed to the scope: allowance = 10 - 7 - 1 = 2.
        await db.query(`INSERT INTO vendors.orders(id, order_no, vendor_id, branch_id, order_type, status, sent_at)
                VALUES (1, 'W06-EXISTING', 7, 1, 'catalog', 'sent_to_vendor', NOW());
            INSERT INTO vendors.order_items(id, order_id, source_line_key, quantity, snapshot_name, snapshot_vendor_tag_id,
                snapshot_master_category, snapshot_gross_weight, snapshot_net_weight)
                VALUES (1, 1, 'W06-EXISTING-LINE', 1, 'BANGLE', 'W06-A1', 'pjws', 12, 10);
            INSERT INTO inventory.order_commitments(order_id, order_line_id, scope_id, mapping_id, committed_pcs, baseline_stock_tag_ids,
                baseline_source_reference, baseline_snapshot_fingerprint)
                VALUES (1, 1, 10, (SELECT id FROM inventory.vendor_product_norm_mappings WHERE replacement_product_code = 'W06-A1'), 1,
                    ARRAY[]::text[], 'w4-06-isolated-proof', 'w4-06-fixture');
            SELECT setval(pg_get_serial_sequence('vendors.orders', 'id'), 1);
            SELECT setval(pg_get_serial_sequence('vendors.order_items', 'id'), 1);`);

        const pieces = [
            { tagId: 'W06-TAG-A1', vendorName: 'W06 Source A', code: 'W06-A1', portalVendorId: 7 },
            { tagId: 'W06-TAG-A2', vendorName: 'W06 Source A', code: 'W06-A2', portalVendorId: 7 },
            { tagId: 'W06-TAG-B1', vendorName: 'W06 Source B', code: 'W06-B1', portalVendorId: 8 },
            /* No norm product is named 'BANGLE CUSTOM', so the name match (owner
               decision 4-Oct-2026) leaves this code unmapped. */
            { tagId: 'W06-TAG-B2', vendorName: 'W06 Source B', code: 'W06-B2-UNMAPPED', portalVendorId: 8, product: 'BANGLE CUSTOM' },
            /* A second sold piece of design W06-A1 (owner decision 18-Oct-2026):
               it goes with A1's line and is never a line of its own. */
            { tagId: 'W06-TAG-A1B', vendorName: 'W06 Source A', code: 'W06-A1', portalVendorId: 7 },
        ];
        for (const piece of pieces) {
            await db.query(`INSERT INTO sales.transactions(sale_date, code, invno, tagid, qty, _main_category, cat, vendorname, vendortagno,
                    gw, nw, dmdwt, age, age_in_ho, _branch_id)
                VALUES ($1::date, 'W06', $2, $3, 1, 'pjws', $6, $4, $5, 12, 10, 0, 10, 10, 1)`,
            [yesterday, `INV-${piece.tagId}`, piece.tagId, piece.vendorName, piece.code, piece.product || 'BANGLE']);
        }
        await db.query(`INSERT INTO sales.sync_log(month_key, target_date, sync_kind, source, status, started_at, finished_at)
            VALUES ($1, $2::date, 'month', 'midnight-cron', 'success', NOW(), NOW())`, [yesterday.slice(0, 7), yesterday]);

        const item = (piece) => ({
            saleDate: yesterday, branchCode: 'W06', invoiceNo: `INV-${piece.tagId}`, tagId: piece.tagId,
            expectedPortalVendorId: piece.portalVendorId,
        });
        const actor = { account_type: 'admin', sub: 1, role: 'super_admin', full_name: 'W4-06 Fixture' };
        const onFixture = { ensureSchema: async () => {}, connect: () => db.connect() };
        const persisted = async () => (await db.query(`SELECT
                (SELECT COUNT(*)::int FROM vendors.orders) AS orders,
                (SELECT COUNT(*)::int FROM vendors.order_items) AS order_items,
                (SELECT COUNT(*)::int FROM vendors.order_status_history) AS history,
                (SELECT COUNT(*)::int FROM vendors.order_requests) AS requests,
                (SELECT COUNT(*)::int FROM inventory.order_commitments) AS commitments,
                (SELECT COALESCE(SUM(committed_pcs - cancelled_pcs - reflected_pcs), 0)::int FROM inventory.order_commitments) AS outstanding_pcs,
                (SELECT COUNT(*)::int FROM audit.stock_order_events) AS audit_events,
                (SELECT COUNT(*)::int FROM sales.replenishment_action_log) AS actions,
                (SELECT COUNT(*)::int FROM inventory.vendor_product_norm_mappings) AS mappings`)).rows[0];
        const sequences = async () => (await db.query(`SELECT
                (SELECT last_value FROM vendors.orders_id_seq)::int AS orders,
                (SELECT last_value FROM vendors.order_items_id_seq)::int AS order_items`)).rows[0];

        const before = await persisted();
        const sequencesBefore = await sequences();
        const preview = await previewWhatIsSoldCapacity({ items: pieces.map(item) }, actor, onFixture);
        const byTag = new Map(preview.items.map((entry) => [entry.tagId, entry]));
        /* Owner decision 4-Oct-2026 (OWNER_DECISIONS batch 25): the norm never blocks a
           What Is Sold piece. Its figures, and why they are missing, are information. */
        assert.equal(preview.ready, true, JSON.stringify(preview.items));
        assert.equal(preview.normLimit, false);
        assert.deepEqual(preview.summary, { pieces: 5, ready: 5, blocked: 0 });

        const unmapped = byTag.get('W06-TAG-B2');
        assert.deepEqual(
            [unmapped.saleDate, unmapped.branchCode, unmapped.invoiceNo, unmapped.code, unmapped.normCode],
            [yesterday, 'W06', 'INV-W06-TAG-B2', null, 'PRODUCT_MAPPING_MISSING'],
            'the unmapped piece is named, has no norm figures, and is still sent',
        );
        assert.deepEqual([unmapped.norm, unmapped.stock, unmapped.commitments, unmapped.requested, unmapped.allowance],
            [null, null, null, null, null]);
        for (const tag of ['W06-TAG-A1', 'W06-TAG-A2', 'W06-TAG-B1', 'W06-TAG-A1B']) {
            const entry = byTag.get(tag);
            assert.equal(entry.code, null, JSON.stringify(entry));
            assert.equal(entry.normCode, 'NORM_CAP_EXCEEDED', JSON.stringify(entry));
            assert.deepEqual([entry.norm, entry.stock, entry.commitments, entry.requested, entry.allowance], [10, 7, 1, 3, 2],
                `${tag}: requested sums the scope's lines (one per design) across vendor groups A and B`);
        }
        assert.deepEqual(await persisted(), before, 'the preview persisted nothing');
        assert.deepEqual(await sequences(), sequencesBefore, 'the preview never inserted, so no order or line id was consumed');
        const openTransactions = await db.query(`SELECT COUNT(*)::int AS count FROM pg_stat_activity
            WHERE datname = current_database() AND state LIKE 'idle in transaction%'`);
        assert.equal(openTransactions.rows[0].count, 0, 'the preview transaction was closed');

        // With norm 20 the same three mapped pieces fit (allowance 12), still summed.
        await db.query('UPDATE inventory.stock_norm_values SET norm_pcs = 20 WHERE slab_id = 12 AND branch_id = 1');
        const roomy = await previewWhatIsSoldCapacity({ items: pieces.slice(0, 3).map(item) }, actor, onFixture);
        assert.equal(roomy.ready, true, JSON.stringify(roomy.items));
        assert.deepEqual(roomy.items.map((entry) => [entry.tagId, entry.requested, entry.allowance]),
            [['W06-TAG-A1', 3, 12], ['W06-TAG-A2', 3, 12], ['W06-TAG-B1', 3, 12]]);
        await db.query('UPDATE inventory.stock_norm_values SET norm_pcs = 10 WHERE slab_id = 12 AND branch_id = 1');
        assert.deepEqual(await persisted(), before);

        /* The real send goes through although vendor A's pieces are over the norm and
         * B2 has no norm mapping: one order per vendor, no commitment and no norm
         * mapping written, and each order's uncapped decision audited. */
        const sent = await sendWhatIsSoldToVendors({
            items: pieces.map(item),
            vendorInstructions: 'W4-06 fixture send',
            requestKey: 'w4-06-fixture-send-1',
        }, actor, onFixture);
        assert.equal(sent.orders.length, 2);
        assert.equal(sent.items.length, 5, 'the response lists every piece');
        const afterSend = await persisted();
        assert.deepEqual(
            [afterSend.orders, afterSend.order_items, afterSend.commitments, afterSend.outstanding_pcs, afterSend.mappings],
            [before.orders + 2, before.order_items + 4, before.commitments, before.outstanding_pcs, before.mappings],
            'two orders with four lines (A1 and A1B are one line); no commitment and no norm mapping',
        );
        const lines = await db.query(`SELECT snapshot_vendor_tag_id, quantity, source_line_key FROM vendors.order_items
            WHERE order_id = ANY($1::int[]) ORDER BY snapshot_vendor_tag_id`, [sent.orders.map((order) => Number(order.id))]);
        assert.deepEqual(lines.rows.map((row) => [row.snapshot_vendor_tag_id, row.quantity]),
            [['W06-A1', 1], ['W06-A2', 1], ['W06-B1', 1], ['W06-B2-UNMAPPED', 1]]);
        assert.equal(lines.rows[0].source_line_key, buildReplacementLine({
            source_sale_date: yesterday, branch_code: 'W06', invoice_no: 'INV-W06-TAG-A1', normalized_tag_id: 'W06-TAG-A1',
        }).sourceLineKey, 'the representative (earliest invoice) is the line');
        const ordered = await db.query(`SELECT source_tag_id, action_status, vendor_order_id FROM sales.replenishment_action_log
            WHERE is_current ORDER BY source_tag_id`);
        const orderOf = new Map(ordered.rows.map((row) => [row.source_tag_id, row]));
        assert.ok(ordered.rows.every((row) => row.action_status === 'ordered'), 'every piece left the queue');
        assert.equal(ordered.rows.length, 5);
        assert.equal(orderOf.get('W06-TAG-A1B').vendor_order_id, orderOf.get('W06-TAG-A1').vendor_order_id,
            'the duplicate is marked ordered with its design\'s order');
        const audit = await db.query(`SELECT event_type, actor_type, actor_id, order_id, after_state
            FROM audit.stock_order_events WHERE event_type LIKE 'order_capacity_%' ORDER BY id`);
        assert.deepEqual(audit.rows.map((row) => [row.event_type, row.actor_type, row.actor_id, row.after_state]), [
            ['order_capacity_committed', 'admin', 1, { replacement: true, uncapped: true, branch_id: 1 }],
            ['order_capacity_committed', 'admin', 1, { replacement: true, uncapped: true, branch_id: 1 }],
        ]);
        assert.deepEqual(audit.rows.map((row) => Number(row.order_id)).sort(), sent.orders.map((order) => Number(order.id)).sort());
    } finally {
        if (created) {
            await db.query(`DROP SCHEMA IF EXISTS ${OWNED_SCHEMAS.join(', ')} CASCADE`);
            const residue = await db.query(`SELECT
                (SELECT COUNT(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%') AS relations,
                (SELECT COUNT(*)::int FROM pg_namespace n
                  WHERE n.nspname NOT IN ('public','information_schema') AND n.nspname NOT LIKE 'pg\\_%') AS schemas`);
            assert.deepEqual(residue.rows[0], { relations: 0, schemas: 0 }, 'cleanup removed every owned schema, table, view and function');
        }
    }
});
