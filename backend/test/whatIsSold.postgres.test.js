import crypto from 'node:crypto';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import {
    buildWhatIsSoldMetadataQuery,
    buildWhatIsSoldRowsQuery,
} from '../src/services/whatIsSold.service.js';

after(async () => {
    await pool.end().catch(() => {});
});

const addDaysYmd = (value, days) => {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day) + days * 86_400_000);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
};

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

test('PostgreSQL eligibility CTE handles returns, resales, duplicates, and inclusive age bounds', async (t) => {
    let client;
    try {
        client = await pool.connect();
    } catch (err) {
        t.skip(`PostgreSQL unavailable (${err.code || err.message})`);
        return;
    }

    let began = false;
    let syntheticPrefix = null;
    try {
        await client.query('BEGIN');
        began = true;
        await ensureActionTableForTransaction(client);
        await ensureVendorMappingTableForTransaction(client);
        await ensureVendorOrderColumnsForTransaction(client);

        /* Pick a month that already has a sales partition. Any day within
         * that month routes to the same partition, while unique tags/vendor
         * keep the synthetic rows isolated from real data. */
        const monthResult = await client.query(`
            SELECT date_trunc('month', MAX(sale_date))::date::text AS month_start
              FROM sales.transactions
        `);
        const monthStart = monthResult.rows[0]?.month_start;
        if (!monthStart) {
            t.skip('sales.transactions has no partition-backed rows to select a rollback test month.');
            return;
        }

        const d0 = addDaysYmd(monthStart, 5);
        const d1 = addDaysYmd(monthStart, 6);
        const d2 = addDaysYmd(monthStart, 7);
        const prefix = `WIS_${crypto.randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`;
        syntheticPrefix = prefix;
        const branch = `${prefix}_BR`;
        const vendor = `${prefix}_VENDOR`;
        const tag = (suffix) => `${prefix}_${suffix}`;
        const saleRow = (suffix, date, qty, category, age, ageInHo, invoiceSuffix, tagOverride = null) => ({
            saleDate: date,
            code: branch,
            invoice: `${prefix}_${invoiceSuffix}`,
            tagId: tagOverride || tag(suffix),
            qty,
            category,
            productName: `${category === 'pjws' ? 'PJWS' : 'DIAMOND'} ${suffix}`,
            vendor,
            vendorTag: `${prefix}_VT_${suffix}`,
            grossWeight: 12.5,
            netWeight: 11.25,
            diamondCarat: category === 'diamond-jewellery' ? 0.75 : 0,
            age,
            ageInHo,
        });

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
        ];

        const insertColumns = [
            'sale_date', 'code', 'invno', 'tagid', 'qty', '_main_category',
            'cat', 'vendorname', 'vendortagno', 'gw', 'nw', 'dmdwt', 'age', 'age_in_ho',
        ];
        const params = [];
        const values = rows.map((row, rowIndex) => {
            const offset = rowIndex * insertColumns.length;
            params.push(
                row.saleDate, row.code, row.invoice, row.tagId, row.qty, row.category,
                row.productName, row.vendor, row.vendorTag, row.grossWeight, row.netWeight,
                row.diamondCarat, row.age, row.ageInHo,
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

        assert.deepEqual(new Set(normalizedTags), new Set([
            tag('D0'), tag('D90'), tag('P0'), tag('P120'), tag('RESALE'), tag('DUP'), tag('NET_ZERO'),
        ]));
        assert.equal(result.rows.length, 7);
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
        assert.equal(reopened.portal_vendor_id, null, 'exact name must not auto-resolve a portal recipient');
        assert.equal(Number(reopened.suggested_portal_vendor_id), Number(exactAccount.rows[0].id));
        assert.equal(reopened.suggested_portal_vendor_name, vendor);
        assert.equal(reopened.mapping_source, null);
        assert.equal(reopened.queue_status, 'blocked');
        assert.equal(reopened.ready_to_send, false);
        assert.equal(reopened.block_reason_code, 'VENDOR_NOT_MAPPED');

        const metadataQuery = buildWhatIsSoldMetadataQuery(filters);
        const metadata = await client.query(metadataQuery.text, metadataQuery.params);
        assert.equal(metadata.rows[0].eligible_count, 6,
            'the returned-after-order snapshot remains visible but is no longer currently eligible');
        assert.equal(metadata.rows[0].filtered_count, 7);
        assert.ok(Array.isArray(metadata.rows[0].portal_vendors));
    } finally {
        if (client) {
            if (began) await client.query('ROLLBACK').catch(() => {});
            if (syntheticPrefix) {
                const residue = await client.query(`
                    SELECT COUNT(*)::int AS count
                      FROM sales.transactions
                     WHERE tagid LIKE $1
                       AND code = $2
                `, [`${syntheticPrefix}_%`, `${syntheticPrefix}_BR`]);
                assert.equal(residue.rows[0].count, 0, 'rollback must remove every synthetic sales row');
            }
            client.release();
        }
    }
});
