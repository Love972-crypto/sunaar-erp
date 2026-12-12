/* Reconcile ERP employee logins with the selected CRM tenant's attendance identities.
 * Operator supplies read-only DSNs separately. Never load the app's default .env.
 * No names, emails, passwords, phone numbers or punch records are read or printed.
 * The result describes directory matches only. An actual device sign-in is a separate check.
 */
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const help = `Usage: node scripts/check-mobile-pilot.mjs --erp-branch CHK --crm-branch <confirmed CRM code> --crm-tenant <UUID> [--details]
Set PILOT_ERP_READONLY_DSN and PILOT_CRM_READONLY_DSN to authorized PostgreSQL read connections.
The CRM branch code must identify the same showroom in the selected tenant. Confirm it in the CRM branch directory.
Counts are printed by default. --details includes employee and account IDs for private operator review.
All active employee logins assigned to the showroom are included. RSO login counts are also reported separately.
Exit 0 = every listed employee matched; 2 = roster empty or contains exceptions; 1 = verification unavailable.`;

// Exact codes after trim and case normalization. Never infer links from a name or digit substring.
const key = value => String(value ?? '').trim().toUpperCase();

export function checkIdentities(erpRows, crmRows, crmBranchId) {
    const byCode = new Map();
    for (const row of crmRows) {
        const code = key(row.emp_code);
        if (!code) continue;
        if (!byCode.has(code)) byCode.set(code, []);
        byCode.get(code).push(row);
    }
    return erpRows.map(row => {
        const code = key(row.emp_code);
        const candidates = byCode.get(code) ?? [];
        const [crm] = candidates;
        let status = 'matched';
        if (!code) status = 'missing_erp_code';
        else if (row.code_count !== 1) status = 'ambiguous_erp_code';
        else if (candidates.length === 0) status = 'missing_crm_code';
        else if (candidates.length > 1) status = 'ambiguous_crm_code';
        else if (crm.branch_id !== crmBranchId) status = 'different_crm_showroom';
        else if (crm.is_active !== true) status = 'inactive_crm_account';
        else if (crm.is_email_verified !== true) status = 'unverified_crm_account';
        else if (crm.partner_type !== 'employee' || crm.role === 'super_admin') status = 'review_crm_account_type';
        return { erp_id: row.id, emp_code: code, erp_role: row.role, crm_id: status === 'matched' ? crm.id : null, status };
    });
}

async function readDirectory(Client, dsn, operation) {
    const client = new Client({ connectionString: dsn, connectionTimeoutMillis: 6000 });
    try {
        await client.connect();
        await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query("SET LOCAL statement_timeout = '10s'");
        return await operation(client);
    } finally {
        // Disconnecting rolls back the read-only transaction, also after a failed query.
        await client.end();
    }
}

async function run() {
    const { values } = parseArgs({ options: {
        'erp-branch': { type: 'string' }, 'crm-branch': { type: 'string' },
        'crm-tenant': { type: 'string' }, details: { type: 'boolean' }, help: { type: 'boolean' },
    } });
    if (values.help) { console.log(help); return; }
    const erpCode = key(values['erp-branch']);
    const crmCode = key(values['crm-branch']);
    const tenant = values['crm-tenant'];
    const erpDsn = process.env.PILOT_ERP_READONLY_DSN;
    const crmDsn = process.env.PILOT_CRM_READONLY_DSN;
    if (!erpCode || !crmCode || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tenant ?? '') || !erpDsn || !crmDsn) {
        console.error(help); process.exitCode = 1; return;
    }
    const { default: pg } = await import('pg');
    const erp = await readDirectory(pg.Client, erpDsn, async db => {
        const branches = await db.query('SELECT id FROM core.v_active_branches WHERE code = $1 AND is_active', [erpCode]);
        if (branches.rowCount !== 1) throw new Error('ERP_BRANCH_NOT_UNIQUE_OR_ACTIVE');
        // Primary and additional assignments both grant showroom access. Restrict the
        // source to the account table for employees, as in ERP authentication.
        const { rows } = await db.query(`WITH active_employees AS (
            SELECT id, emp_code, role, branch_id, branch_ids,
                   (COUNT(*) OVER (PARTITION BY UPPER(BTRIM(emp_code))))::int AS code_count
              FROM hr.employees WHERE is_active
        ) SELECT id, emp_code, role, code_count FROM active_employees
            WHERE branch_id = $1 OR $1 = ANY(branch_ids) ORDER BY id`, [branches.rows[0].id]);
        return rows;
    });
    const crm = await readDirectory(pg.Client, crmDsn, async db => {
        await db.query("SELECT set_config('app.tenant_id', $1, TRUE)", [tenant]);
        const branches = await db.query(`SELECT id FROM anvatrix.branches
            WHERE tenant_id = $1 AND UPPER(BTRIM(code)) = $2 AND is_active`, [tenant, crmCode]);
        if (branches.rowCount !== 1) throw new Error('CRM_BRANCH_NOT_UNIQUE_OR_ACTIVE');
        const { rows } = await db.query(`SELECT id, emp_code, branch_id, is_active, is_email_verified, role, partner_type
            FROM anvatrix.users WHERE tenant_id = $1 AND UPPER(BTRIM(emp_code)) = ANY($2::text[])`,
        [tenant, [...new Set(erp.map(u => key(u.emp_code)).filter(Boolean))]]);
        return { branchId: branches.rows[0].id, rows };
    });
    const results = checkIdentities(erp, crm.rows, crm.branchId);
    const counts = {}, rso_counts = {};
    for (const row of results) {
        counts[row.status] = (counts[row.status] ?? 0) + 1;
        if (row.erp_role === 'user') rso_counts[row.status] = (rso_counts[row.status] ?? 0) + 1;
    }
    console.log(JSON.stringify({ erp_branch: erpCode, crm_branch: crmCode, total: erp.length, counts,
        rso_counts, ...(values.details ? { identities: results } : {}) }, null, 2));
    if (!results.length || results.some(row => row.status !== 'matched')) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    run().catch(error => {
        // Database connection errors may quote connection details. Emit identifiers only.
        const code = error.code ?? error.message;
        console.error('Directory check unavailable:', /^[A-Z][A-Z0-9_]{1,75}$/.test(code) ? code : 'DIRECTORY_READ_FAILED');
        process.exitCode = 1;
    });
}
