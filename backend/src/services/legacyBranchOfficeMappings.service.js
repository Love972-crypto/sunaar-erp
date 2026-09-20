import { pool } from '../config/db.js';
import { reportingSelection } from './reportingScope.service.js';
import { withReportingSnapshot } from './reportingSnapshot.service.js';

// Routing evidence never supplies the expected showroom roster. A registered
// showroom can legitimately have no source mapping yet.
// ROSTER (W2-10): only active showrooms' evidence is read, so a closed
// showroom's old office id cannot make an active showroom's mapping ambiguous.
export const legacyBranchOfficeMappings = async ({ client = pool } = {}) => {
    const { rows } = await client.query(`
        SELECT DISTINCT dp._branch_id AS branch_id, split_part(dp.store_code,'-',1)::int AS boid
          FROM collections.daily_performance dp
          JOIN core.v_active_branches b ON b.id=dp._branch_id
         WHERE dp.store_code ~ '^[0-9]+-' AND b.is_active=TRUE`);
    return resolveLegacyBranchOfficeMappings(rows);
};

export const resolveLegacyBranchOfficeMappings = (rows = []) => {
    const byBranch = new Map();
    const byBoid = new Map();
    for (const row of rows) {
        const branch = Number(row.branch_id), boid = Number(row.boid);
        if (!Number.isSafeInteger(branch) || !Number.isSafeInteger(boid) || boid <= 0) continue;
        if (!byBranch.has(branch)) byBranch.set(branch, new Set());
        if (!byBoid.has(boid)) byBoid.set(boid, new Set());
        byBranch.get(branch).add(boid);
        byBoid.get(boid).add(branch);
    }
    return branchId => {
        const options = [...(byBranch.get(Number(branchId)) || [])];
        if (!options.length) return { boid: null, status: 'mapping_missing' };
        if (options.length !== 1 || byBoid.get(options[0]).size !== 1) return { boid: null, status: 'mapping_ambiguous' };
        return { boid: options[0], status: 'mapped' };
    };
};

export const reportBranchOptions = user => withReportingSnapshot(async client => {
    const scope = await reportingSelection(user, null, null, { client });
    const resolve = await legacyBranchOfficeMappings({ client });
    return scope.roster.map(branch => ({
        id: Number(branch.id), code: branch.code, name: branch.name,
        ...resolve(branch.id),
    }));
});
