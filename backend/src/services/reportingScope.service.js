import { pool } from '../config/db.js';

export const normalizeReportingBranches = (value) => {
    if (value == null || value === '') return null;
    const values = Array.isArray(value) ? value : [value];
    if (values.some((item) => typeof item !== 'string')) throw Object.assign(new Error('Invalid showroom filter.'), { status: 400 });
    const codes = [...new Set(values.flatMap((item) => item.split(',')).map((item) => item.trim().toUpperCase()).filter(Boolean))].sort();
    return codes.length ? codes : null;
};

/** Resolve against the entire authorized active roster, never a fact/config table.
 * ROSTER (W2-10): core.v_active_branches does not filter on is_active, so the
 * predicate is explicit; a closed showroom is never offered or selectable.
 * sellingOnly: warehouses (sells = FALSE) are omitted — use on sales, targets,
 * and home showroom performance. Stock keeps the default (includeWarehouses).
 * A provided transaction client keeps scope and facts in the caller's snapshot.
 * Empty selection means all authorized; any unknown/disallowed code denies the set.
 */
export const reportingSelection = async (user, branchCode, branchCodes, {
    client = pool,
    sellingOnly = false,
} = {}) => {
    const codes = normalizeReportingBranches(branchCodes ?? branchCode);
    const allowed = user && ['super_admin', 'admin'].includes(user.role) ? null
        : (Array.isArray(user?.branch_ids) ? user.branch_ids : []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
    const { rows: roster } = await client.query(`SELECT id, code, name, active_since, sells
        FROM core.v_active_branches WHERE is_active = TRUE
        ${sellingOnly ? 'AND sells = TRUE' : ''}
        AND ($1::int[] IS NULL OR id = ANY($1::int[])) ORDER BY code`, [allowed]);
    const selected = codes ? roster.filter((branch) => codes.includes(String(branch.code).trim().toUpperCase())) : roster;
    const valid = !codes || selected.length === codes.length;
    return { roster, selected: valid ? selected : [], ids: valid ? selected.map((branch) => Number(branch.id)) : [],
        public: { branchCodes: codes, valid } };
};
