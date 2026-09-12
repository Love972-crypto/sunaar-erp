/* Only the Achievement adapter reads data in this pilot. Dependency injection
   keeps tests off databases; imports of legacy readers are lazy and private. */
import { normalizeAiActor, normalizeAiPageContext } from '../config/aiPages.js';
import { aiFiniteNumber, aiMonthPeriod, aiTodayIst, calculateTargetEffort, formatAiFact, formatAiMonthLabel } from '../utils/aiCalculations.js';
import { empCodeKey } from '../utils/rso.js';
import { createHash } from 'node:crypto';

export { normalizeAiPageContext, listAiPages } from '../config/aiPages.js';

const MAX_ENTITIES = 10;
const HEADS = { sale: 'Sale', diamond: 'Diamond', antique: 'Antique', kitty: 'Kitty', collection: 'Collection' };
const SOURCES = {
    sales: { table: 'sales.branch_day_sync', daily: true, label: 'Sales branch/day synchronization' },
    kitty: { table: 'kitty.branch_day_sync', daily: false, label: 'Kitty monthly synchronization' },
    collection: { table: 'collections.branch_day_sync', daily: false, label: 'Collections monthly synchronization' },
};
const failure = (message, status = 503, code = 'AI_DATA_UNAVAILABLE') => Object.assign(new Error(message), { status, code, expose: true });
const text = (value, max = 120) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, max) : '';
const finite = aiFiniteNumber;
const sourceForHead = (head) => head === 'kitty' ? 'kitty' : head === 'collection' ? 'collection' : 'sales';
const unknownSource = () => ({ complete: false, syncedAt: null, status: 'missing' });
const stamp = (value) => {
    if (value == null) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

/* Daily sales need every eligible day. Month-grained sources need the monthly
   branch row refreshed through the selected cutoff; a stale current-month row
   cannot prove zero activity. Kitty has no daily allocation, so an opening
   partway through the month cannot establish post-opening-only actuals.
   Global booleans validate transferred-RSO totals;
   no unscoped branch identities, counts or amounts leave this query. */
const coverageSql = ({ table, daily }) => `
    WITH roster AS MATERIALIZED (
        SELECT id, code, active_since FROM core.v_active_branches WHERE is_active=TRUE
    ), source_coverage AS (
        SELECT r.id, r.code,
            (r.active_since IS NOT NULL AND r.active_since <= $2::date
             AND ${daily
                ? `(SELECT COUNT(*) FROM ${table} d WHERE d.branch_code=r.code
                        AND d.sale_date BETWEEN GREATEST($1::date,r.active_since) AND $2::date)
                    = ($2::date-GREATEST($1::date,r.active_since)+1)
                  AND NOT EXISTS (SELECT 1 FROM sales.transactions s WHERE s._branch_id=r.id
                        AND s.sale_date >= $1::date AND s.sale_date < r.active_since)`
                : `${table === 'kitty.branch_day_sync' ? 'r.active_since <= $1::date AND ' : ''}
                    (SELECT MAX(d.last_sync_at) AT TIME ZONE 'Asia/Kolkata' FROM ${table} d
                        WHERE d.branch_code=r.code AND d.sale_date=$1::date)::date >= $2::date
                    ${table === 'collections.branch_day_sync'
                        ? `AND NOT EXISTS (SELECT 1 FROM collections.daily_performance p WHERE p._branch_id=r.id
                            AND p.collection_date >= $1::date AND p.collection_date < r.active_since)` : ''}`}
            ) IS TRUE AS complete,
            (SELECT MAX(d.last_sync_at) FROM ${table} d WHERE d.branch_code=r.code
                AND ${daily ? 'd.sale_date BETWEEN GREATEST($1::date,r.active_since) AND $2::date' : 'd.sale_date=$1::date'}) AS synced_at,
            (r.active_since IS NOT NULL AND r.active_since <= $2::date) AS eligible
        FROM roster r
    ), all_sources AS (
        SELECT COUNT(*) > 0 AND COALESCE(BOOL_AND(complete), FALSE) AS complete,
               MIN(synced_at) AS synced_at FROM source_coverage
         WHERE eligible AND ($4::text[] IS NULL OR NOT (code = ANY($4::text[])))
    )
    SELECT c.id AS branch_id,c.complete,c.synced_at,
           a.complete AS rso_complete,a.synced_at AS rso_synced_at
      FROM source_coverage c CROSS JOIN all_sources a
     WHERE ($3::int[] IS NULL OR c.id=ANY($3::int[])) ORDER BY c.id`;

export const readAiTargetCoverage = async ({ query, period, branchIds, now = new Date(), sourceMaxAgeMinutes = 60, nonSellingBranches = null }) => {
    const result = { branches: {}, rso: {}, unavailableSources: [] };
    if (!period.through || (Array.isArray(branchIds) && !branchIds.length)) return result;
    const maximumAge = Number(sourceMaxAgeMinutes);
    if (!Number.isFinite(maximumAge) || maximumAge < 1 || maximumAge > 1440) {
        throw failure('AI source freshness configuration is invalid.', 503, 'AI_CONFIG_INVALID');
    }
    const at = new Date(now).getTime();
    const isCurrent = period.through === aiTodayIst(now);
    const sourceState = (complete, rawStamp) => {
        const syncedAt = stamp(rawStamp);
        const age = syncedAt === null ? Infinity : at - Date.parse(syncedAt);
        const fresh = syncedAt !== null && (!isCurrent || (age >= -60_000 && age <= maximumAge * 60_000));
        return { complete: complete === true && fresh, syncedAt,
            status: complete !== true ? 'missing' : !fresh ? 'stale' : 'covered',
            ...(isCurrent ? { maximumAgeMinutes: maximumAge } : {}) };
    };
    const attempts = await Promise.allSettled(Object.entries(SOURCES).map(async ([source, config]) => {
        const { rows } = await query(coverageSql(config),
            [period.from, period.through, branchIds, nonSellingBranches?.length ? nonSellingBranches : null]);
        return { source, rows };
    }));
    attempts.forEach((attempt, index) => {
        const source = Object.keys(SOURCES)[index];
        if (attempt.status !== 'fulfilled') {
            result.unavailableSources.push(source);
            result.rso[source] = unknownSource();
            return;
        }
        for (const row of attempt.value.rows) {
            if (Array.isArray(branchIds) && !branchIds.includes(Number(row.branch_id))) continue;
            const branch = result.branches[String(row.branch_id)] ||= {};
            branch[source] = sourceState(row.complete, row.synced_at);
            result.rso[source] = sourceState(row.rso_complete, row.rso_synced_at);
        }
    });
    return result;
};

/* A branch that never sells cannot contribute to any representative's total, yet
   its permanently absent sales rows fail the global completeness check that RSO
   actuals depend on, withholding every RSO figure forever. This list is
   OWNER-DECLARED. Never infer it from missing data: that would silently drop a
   real showroom the first time a sync fails. */
export const readAiNonSellingBranches = async ({ query }) => {
    try {
        const { rows } = await query("SELECT value FROM integrations.ai_settings WHERE key='non_selling_branches'");
        return [...new Set(String(rows?.[0]?.value || '').split(',')
            .map((code) => code.trim().toUpperCase())
            .filter((code) => /^[A-Z0-9_-]{1,20}$/.test(code)))];
    } catch { return []; }
};

/* The legacy target service caches employee/branch maps. Recheck team-row
   membership before exposing it so a transfer cannot leave stale visibility. */
export const readAiRsoAssignments = async ({ query, keys }) => {
    const codes = [...new Set(keys.filter((key) => /^E:[1-9]\d{0,14}$/.test(key)).map((key) => key.slice(2)))];
    if (!codes.length) return [];
    const { rows } = await query(`SELECT emp_code, branch_id FROM hr.employees
        WHERE is_active=TRUE AND role='user'
          AND substring(emp_code::text from '[0-9]+')::numeric=ANY($1::numeric[])`, [codes]);
    return rows.map((row) => ({ key: empCodeKey(row.emp_code), branchId: Number(row.branch_id) }));
};

/* Legacy optional-source readers swallow SQL failures into empty maps. Match
   their displayed actuals against successful, narrowly scoped source reads;
   these values are verification only and never replace dashboard metrics. */
export const readAiSupplementalActuals = async ({ query, period, rows }) => {
    const actuals = {};
    if (!period.through) return actuals;
    const configs = [
        { type: 'showroom', slug: 'kitty', table: 'kitty.monthly_performance', column: '_branch_id', cast: 'int', value: 'new_value_total', monthly: true },
        { type: 'rso', slug: 'kitty', table: 'kitty.monthly_performance', column: 'rso_key', cast: 'text', value: 'new_value_total', monthly: true },
        { type: 'rso', slug: 'collection', table: 'collections.daily_performance', column: 'rso_key', cast: 'text', value: 'collection_value', monthly: false },
    ];
    const attempts = await Promise.allSettled(configs.map(async (config) => {
        const ids = [...new Set(rows.filter((row) => row.entity.type === config.type
            && (config.type === 'showroom' ? /^[1-9]\d{0,9}$/.test(row.entity.id) : /^E:[1-9]\d{0,14}$/.test(row.entity.id))
            && row.heads.some((head) => head.slug === config.slug && head.coverage))
            .map((row) => row.entity.id))];
        if (!ids.length) return;
        const result = await query(`WITH wanted AS (SELECT unnest($2::${config.cast}[]) AS entity_id)
            SELECT w.entity_id::text AS entity_id, COALESCE(SUM(p.${config.value}),0)::float AS actual
            FROM wanted w LEFT JOIN ${config.table} p ON p.${config.column}=w.entity_id
                AND ${config.monthly ? 'p.period_month=$1::date'
                    : "p.collection_date >= $1::date AND p.collection_date < ($1::date + INTERVAL '1 month')"}
            GROUP BY w.entity_id`, [period.from, ids]);
        return { config, ids, rows: result.rows };
    }));
    // Source-specific failures deliberately leave no verified value, so only
    // affected heads are withheld. A sibling source can still be used.
    for (const attempt of attempts) {
        if (attempt.status !== 'fulfilled' || !attempt.value) continue;
        const { config, ids, rows: verifiedRows } = attempt.value;
        for (const row of verifiedRows) {
            if (ids.includes(String(row.entity_id))) actuals[`${config.type}:${row.entity_id}:${config.slug}`] = finite(row.actual);
        }
    }
    return actuals;
};

let defaultReadersPromise;
const defaultReaders = () => {
    defaultReadersPromise ||= Promise.all([
        import('./targets.service.js'), import('./branchRoster.service.js'), import('../config/db.js'),
    ]).then(([targets, branches, { pool }]) => ({
        getDashboard: targets.getDashboard, rosterFor: branches.rosterFor,
        query: (...args) => pool.query(...args),
    }));
    return defaultReadersPromise;
};

/* Saved RSO evidence must stop being visible after a team transfer, even when
   the manager's own branch/role did not change. This is authorization metadata
   only: no salaries, names or financial queries are used for history access. */
export const readAiTeamMembership = async ({ query, scope }) => {
    if ((Array.isArray(scope.branchIds) && !scope.branchIds.length)
        || (scope.ownRsoOnly && !/^E:[1-9]\d{0,14}$/.test(scope.ownRsoKey || ''))) return [];
    const { rows } = await query(`SELECT e.id, e.emp_code, e.branch_id,
            to_char(b.active_since,'YYYY-MM-DD') AS active_since
        FROM hr.employees e
        JOIN core.v_active_branches b ON b.id=e.branch_id AND b.is_active=TRUE
        WHERE e.is_active=TRUE AND e.role='user'
          AND ($1::int[] IS NULL OR e.branch_id=ANY($1::int[]))
          AND ($2::numeric IS NULL OR substring(e.emp_code::text from '[0-9]+')::numeric=$2::numeric)
        ORDER BY e.id LIMIT 10001`, [scope.branchIds, scope.ownRsoOnly ? scope.ownRsoKey.slice(2) : null]);
    if (rows.length > 10000) throw failure('Your team scope is too large for the assistant. Narrow access before continuing.', 503, 'AI_SCOPE_UNAVAILABLE');
    return rows.map((row) => ({ memberId: String(row.id), key: empCodeKey(row.emp_code),
        branchId: Number(row.branch_id), activeSince: row.active_since || null }));
};

export const resolveAiPageContext = async (input = {}, injected) => {
    const normalized = normalizeAiPageContext(input);
    if (normalized.page.key !== 'targets.achievement' || normalized.filters.tab !== 'rsos') return normalized;
    const readers = injected || await defaultReaders();
    let members;
    try {
        members = readers.readTeamMembership ? await readers.readTeamMembership({ scope: normalized.scope })
            : await readAiTeamMembership({ query: readers.query, scope: normalized.scope });
    } catch {
        throw failure('Your current team access could not be verified. Try again shortly.', 503, 'AI_SCOPE_UNAVAILABLE');
    }
    const { scope } = normalized;
    const permitted = (Array.isArray(members) ? members : []).filter((member) =>
        /^E:[1-9]\d{0,14}$/.test(member.key) && Number.isSafeInteger(Number(member.branchId))
        && Number(member.branchId) > 0 && (scope.branchIds === null || scope.branchIds.includes(Number(member.branchId)))
        && (!scope.ownRsoOnly || member.key === scope.ownRsoKey));
    const selected = normalized.filters.selectedEntity;
    if (selected && !permitted.some((member) => member.key === selected.id)) {
        throw failure('The selected record is outside your current access.', 403, 'AI_FORBIDDEN');
    }
    const membership = permitted.map((member) => ({ id: String(member.memberId || member.key), key: member.key,
        branchId: Number(member.branchId), activeSince: member.activeSince || null }))
        .sort((left, right) => left.id.localeCompare(right.id) || left.key.localeCompare(right.key) || left.branchId - right.branchId);
    const authorizationRevision = createHash('sha256').update(JSON.stringify(membership)).digest('hex');
    return { ...normalized, authorizationRevision,
        contextKey: createHash('sha256').update(`${normalized.contextKey}:${authorizationRevision}`).digest('hex') };
};

const projectHead = (head, slug, source, branchStatus, hasScheme) => {
    const targetKind = head?.is_ratio === true || head?.method === 'ratio_of_total_sale' ? 'ratio' : 'absolute';
    const complete = hasScheme && branchStatus === 'eligible' && source.complete === true && head?.pending !== true;
    // Ratio targets depend on actual total sale, so they are unknown with
    // incomplete sales evidence even when a configured percentage exists.
    const target = targetKind === 'ratio' && !complete ? null : finite(head?.target);
    const targetSet = hasScheme && target !== null && target > 0 && head?.state !== 'not-set';
    const actual = complete ? finite(head?.actual) : null;
    const tiers = Array.isArray(head?.tiers) ? head.tiers.slice(0, 12).map((tier) => ({
        tier: finite(tier.tier), target: targetKind === 'ratio' && !complete ? null : finite(tier.target),
        configuredRatio: tier.is_ratio ? finite(tier.param) : null,
        achievementPct: complete ? finite(tier.achievement_pct) : null,
    })) : [];
    return {
        slug, label: HEADS[slug], targetKind, target: targetSet ? target : null,
        targetStatus: targetKind === 'ratio' && finite(head?.param) > 0 ? 'configured' : targetSet ? 'configured' : 'not_set',
        configuredRatio: targetKind === 'ratio' ? finite(head?.param) : null,
        actual, achievementPct: complete && targetSet ? finite(head?.achievement_pct) : null,
        actualRatio: complete && targetKind === 'ratio' ? finite(head?.actual_ratio) : null,
        source: SOURCES[sourceForHead(slug)].table, sourceSyncedAt: source.syncedAt || null,
        sourceStatus: source.status || (source.complete ? 'covered' : 'missing'),
        coverage: complete && actual !== null, status: branchStatus !== 'eligible' ? branchStatus
            : source.status === 'stale' ? 'source_stale' : actual === null ? 'source_incomplete'
                : actual === 0 ? 'covered_zero' : 'covered',
        tiers,
    };
};

/* A future month has no `through` date. Reporting every showroom as
   'pre_opening' would claim a showroom trading since 2022 had not opened yet,
   so the period itself is named instead. Both states stay non-eligible, so
   actuals, achievement and effort remain withheld exactly as before. */
const eligibleState = (branch, period) => !branch.activeSince ? 'not_trading'
    : period.status === 'future' ? (branch.activeSince > period.to ? 'pre_opening' : 'future_period')
    : !period.through || branch.activeSince > period.through ? 'pre_opening' : 'eligible';
const normalizeRoster = (rows, scope) => (Array.isArray(rows) ? rows : []).filter((branch) =>
    Number.isSafeInteger(Number(branch.id)) && Number(branch.id) > 0
    && (scope.branchIds === null || scope.branchIds.includes(Number(branch.id)))).map((branch) => ({
    id: Number(branch.id), code: text(branch.code), name: text(branch.name),
    activeSince: typeof branch.activeSince === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(branch.activeSince) ? branch.activeSince : null,
}));

/** Server evidence only: never pass browser data, arbitrary endpoints, service
 * names or unprojected getDashboard results to the provider. */
export const buildAiContext = async (input = {}, injected) => {
    const normalized = await resolveAiPageContext(input, injected);
    const now = input.now instanceof Date ? input.now : new Date(input.now ?? Date.now());
    if (!Number.isFinite(now.getTime())) throw failure('Invalid request date.', 400, 'AI_CONTEXT_INVALID');
    const context = {
        ...normalized, generatedAt: now.toISOString(), period: null, evidence: [],
        calculations: [], numericFacts: [], limitations: [],
    };
    context.evidence.push({ id: 'page_guidance', source: 'approved_page_help', label: normalized.page.title,
        path: normalized.page.path, guidance: normalized.guidance });
    if (normalized.page.mode === 'guidance') {
        context.limitations.push('This page currently provides procedural guidance only. No live page data or lesson content has been retrieved.');
        return context;
    }

    const identity = normalizeAiActor(input.actor);
    const readers = injected || await defaultReaders();
    const { filters, scope } = normalized;
    const period = aiMonthPeriod(filters.month, now);
    context.period = period;
    context.guidance.push(filters.tab === 'showrooms'
        ? 'The selected tab contains full permitted SHOWROOM targets and sales, not personal RSO targets. Ask the user to switch to the RSO tab for personal achievement.'
        : 'The selected tab contains permitted individual RSO targets; do not describe them as showroom or network totals.');
    let roster, dashboard, coverage, assignments, nonSelling = [];
    try {
        roster = normalizeRoster(await readers.rosterFor(identity), scope);
        if (!roster.length) {
            if (filters.selectedEntity) throw failure('The selected record is outside your access.', 403, 'AI_FORBIDDEN');
            context.limitations.push('No active roster showrooms are available in your current account scope. No performance figures were retrieved.');
            return context;
        }
        if (filters.selectedEntity?.type === 'showroom' && !roster.some((branch) => String(branch.id) === filters.selectedEntity.id)) {
            throw failure('The selected record is outside your access.', 403, 'AI_FORBIDDEN');
        }
        nonSelling = readers.readNonSellingBranches
            ? await readers.readNonSellingBranches()
            : await readAiNonSellingBranches({ query: readers.query });
        [dashboard, coverage] = await Promise.all([
            readers.getDashboard({ month: filters.month, user: identity }),
            readers.readCoverage ? readers.readCoverage({ period, branchIds: scope.branchIds, nonSellingBranches: nonSelling })
                : readAiTargetCoverage({ query: readers.query, period, branchIds: scope.branchIds, now,
                    nonSellingBranches: nonSelling,
                    // `??` alone would pass an empty string straight through and
                    // hard-fail the assistant on an unset-but-present variable.
                    sourceMaxAgeMinutes: readers.sourceMaxAgeMinutes
                        ?? (String(process.env.AI_SOURCE_MAX_AGE_MINUTES ?? '').trim() || 60) }),
        ]);
        const keys = filters.tab === 'rsos' ? (dashboard?.rsos || []).map((row) => String(row.rso_key || '')) : [];
        assignments = !keys.length ? [] : readers.readRsoAssignments ? await readers.readRsoAssignments({ keys })
            : await readAiRsoAssignments({ query: readers.query, keys });
    } catch (error) {
        if (error?.expose && error.status === 403) throw error;
        throw failure('Achievement data is temporarily unavailable. Try again shortly.');
    }
    const hasScheme = !!dashboard?.scheme;
    if (!hasScheme) context.limitations.push('No target scheme is configured for this month; the dashboard cannot establish sales actuals without that scheme.');
    if (period.status === 'future') context.limitations.push('The selected month has not started. No future sales actuals or daily sales claims are available.');
    if (coverage.unavailableSources?.length) context.limitations.push('Some synchronization evidence is unavailable. Related actuals and calculations are withheld.');
    if (roster.some((branch) => branch.activeSince > period.from && branch.activeSince <= period.through)) {
        context.limitations.push('Kitty monthly totals cannot separate pre-opening activity in a showroom that first opened during the selected month. Related actuals remain unavailable.');
    }
    const byBranch = new Map(roster.map((branch) => [branch.id, branch]));
    const safeRows = [];
    if (filters.tab === 'showrooms') {
        const values = new Map((dashboard?.stores || []).map((row) => [Number(row.branch_id), row]));
        for (const branch of roster) {
            const row = values.get(branch.id);
            const branchStatus = eligibleState(branch, period);
            const sources = coverage.branches?.[branch.id] || {};
            safeRows.push({ entity: { type: 'showroom', id: String(branch.id), label: branch.name || branch.code,
                branchCode: branch.code, activeSince: branch.activeSince }, branchStatus,
                searchText: `${branch.name} ${branch.code}`,
                heads: Object.keys(HEADS).filter((slug) => slug !== 'collection').map((slug) =>
                    projectHead(row?.heads?.[slug], slug, sources[sourceForHead(slug)] || unknownSource(), branchStatus, hasScheme)) });
        }
    } else {
        const currentAssignments = new Map((assignments || []).map((row) => [row.key, Number(row.branchId)]));
        // A CEO's Achievement page also lists imported salary rows with no live
        // employee account. Those cannot be scoped, so they are excluded — but
        // the exclusion is disclosed rather than silently changing the roster.
        let unassigned = 0;
        for (const row of dashboard?.rsos || []) {
            const key = String(row.rso_key || '');
            if (!/^E:[1-9]\d{0,14}$/.test(key) || (scope.ownRsoOnly && (!scope.ownRsoKey || key !== scope.ownRsoKey))) continue;
            const currentBranchId = currentAssignments.get(key);
            // Require current active employee assignment for every RSO in the
            // pilot. Missing/non-login legacy salary rows are not AI evidence.
            if (!currentBranchId || !byBranch.has(currentBranchId)) { unassigned += 1; continue; }
            const branch = byBranch.get(currentBranchId);
            const branchStatus = eligibleState(branch, period);
            safeRows.push({ entity: { type: 'rso', id: key, label: scope.ownRsoOnly ? 'Your performance' : text(row.rso_name) || 'Assigned RSO',
                branchCode: branch.code, activeSince: branch.activeSince }, branchStatus,
                searchText: `${text(row.rso_name)} ${text(String(row.emp_code || ''))} ${branch.code}`,
                heads: Object.keys(HEADS).filter((slug) => row.heads?.[slug]).map((slug) =>
                    projectHead(row.heads[slug], slug, coverage.rso?.[sourceForHead(slug)] || unknownSource(), branchStatus, hasScheme)) });
        }
        if (unassigned > 0) {
            context.limitations.push(`${unassigned} representative row(s) visible on this report have no active employee account and were excluded from this answer. Their figures are unavailable here, not zero.`);
        }
        context.limitations.push('RSO actuals follow employee code across showrooms. Completeness is checked across possible trading sources without exposing other showrooms or employees.');
        if (nonSelling.length) {
            context.limitations.push(`Completeness for representative totals excludes ${nonSelling.length} branch(es) recorded as non-selling (${nonSelling.join(', ')}). They are not showrooms for sales purposes; this is a recorded setting, not an inference from absent data.`);
        }
    }
    const selected = filters.selectedEntity;
    if (selected && !safeRows.some((row) => row.entity.type === selected.type && row.entity.id === selected.id)) {
        throw failure('The selected record is outside your access or no longer available.', 403, 'AI_FORBIDDEN');
    }
    const search = filters.search.toLocaleLowerCase();
    const matching = safeRows.filter((row) => (!selected || row.entity.id === selected.id)
        && (!search || row.searchText.toLocaleLowerCase().includes(search)));
    matching.sort((a, b) => (b.heads.find((head) => head.slug === 'sale')?.actual ?? -Infinity)
        - (a.heads.find((head) => head.slug === 'sale')?.actual ?? -Infinity) || a.entity.id.localeCompare(b.entity.id));
    // Ranking by Sale actual sends every unknown actual to the bottom, so the cap
    // would cut exactly the missing/stale/pre-opening rows and, with them, the
    // evidence that triggers the "missing is not zero" caveat below. Measure the
    // omission before slicing and state the bias explicitly.
    const omittedIncomplete = matching.slice(MAX_ENTITIES)
        .filter((row) => !row.heads.length || row.heads.some((head) => !head.coverage)).length;
    if (matching.length > MAX_ENTITIES) {
        context.limitations.push(`Only a bounded set of matching records is included. Choose a specific record for a focused answer; these rows are not a complete network subtotal. ${matching.length - MAX_ENTITIES} permitted record(s) were omitted, ranked by Sale actual, so records whose actual could not be established are omitted first${omittedIncomplete ? `; ${omittedIncomplete} of the omitted record(s) had incomplete evidence` : ''}. Do not treat the included rows as the full or the worst-performing set.`);
    }
    if (!matching.length) context.limitations.push('No permitted records match the applied tab, search and selected record. No performance ranking can be inferred.');
    const included = matching.slice(0, MAX_ENTITIES);
    let supplemental = {};
    if (included.some((row) => row.heads.some((head) => ['kitty', 'collection'].includes(head.slug) && head.coverage))) {
        try {
            supplemental = readers.readSupplementalActuals ? await readers.readSupplementalActuals({ period, rows: included })
                : await readAiSupplementalActuals({ query: readers.query, period, rows: included });
        } catch { /* No successful verification means no optional-source actual. */ }
    }
    for (const row of included) for (const head of row.heads) {
        if (!['kitty', 'collection'].includes(head.slug) || !head.coverage) continue;
        const verified = finite(supplemental?.[`${row.entity.type}:${row.entity.id}:${head.slug}`]);
        if (verified !== null && Math.round(verified * 100) === Math.round(head.actual * 100)) continue;
        head.actual = null;
        head.achievementPct = null;
        head.actualRatio = null;
        head.coverage = false;
        head.sourceStatus = verified === null ? 'unverified' : 'inconsistent';
        head.status = 'source_incomplete';
        if (head.targetKind === 'ratio') head.target = null;
        head.tiers = head.tiers.map((tier) => ({ ...tier, achievementPct: null,
            ...(head.targetKind === 'ratio' ? { target: null } : {}) }));
    }
    const entityNames = [];
    const addFact = (id, label, value, unit, evidenceId) => {
        if (finite(value) === null) return;
        context.numericFacts.push({ id, label, value: finite(value), formattedValue: formatAiFact(value, unit), unit, evidenceId });
    };
    for (const row of included) {
        // A showroom or representative whose NAME carries a digit ("New Showroom
        // 18", emp code 007) could not be named at all: grounding rejects literal
        // digits, so the model had no lawful way to say which record it meant and
        // every answer mentioning it was thrown away. Publish the display name as
        // an approved text fact, exactly like the selected period.
        let named = false;
        for (const head of row.heads) {
            const prefix = `${row.entity.type}_${row.entity.id.replace(':', '_')}_${head.slug}`;
            const evidenceId = `target_${prefix}`;
            if (!named) {
                named = true;
                entityNames.push({
                    id: `name_${row.entity.type}_${row.entity.id.replace(':', '_')}`,
                    label: `${row.entity.type === 'showroom' ? 'Showroom' : 'Representative'} name`,
                    value: null, formattedValue: row.entity.label, unit: 'text', evidenceId,
                });
            }
            context.evidence.push({ id: evidenceId, source: 'targets.getDashboard', label: `${row.entity.label} — ${head.label}`,
                path: normalized.page.path, month: filters.month, entity: row.entity, metric: head });
            addFact(`${prefix}_target`, `${head.label} target`, head.target, 'INR', evidenceId);
            addFact(`${prefix}_actual`, `${head.label} actual`, head.actual, 'INR', evidenceId);
            addFact(`${prefix}_achievement`, `${head.label} achievement`, head.achievementPct, '%', evidenceId);
            addFact(`${prefix}_configured_ratio`, `${head.label} configured mix`, head.configuredRatio, '%', evidenceId);
            addFact(`${prefix}_actual_ratio`, `${head.label} actual mix`, head.actualRatio, '%', evidenceId);
            // Targets in a future or not-yet-trading scope can be explained as
            // configuration, but never turn absent actuals into a daily plan.
            const calculation = calculateTargetEffort({ month: filters.month, now, target: head.target,
                actual: head.actual, targetKind: head.targetKind, coverageComplete: head.coverage });
            const calculationId = `effort_${prefix}`;
            context.calculations.push({ id: calculationId, evidenceId, entity: row.entity,
                head: head.slug, ...calculation });
            for (const [field, suffix, label, unit] of [
                ['remaining', 'remaining', 'Remaining target', 'INR'],
                ['remainingDays', 'days', 'Remaining calendar days', 'days'],
                ['dailySales', 'daily_sales', 'Required daily sales scenario', 'INR'],
                ['dailyBills', 'daily_bills', 'Required daily bills scenario', 'bills'],
            ]) addFact(`${prefix}_${suffix}`, `${head.label}: ${label}`, calculation[field], unit, evidenceId);
        }
    }
    // The selected month is server-normalized page scope, but its name carries
    // digits ("September 2026"). Without an approved placeholder the model
    // writes a literal year and grounding rejects an otherwise correct answer.
    // Added only once real business facts exist, so a scope with nothing to
    // report still exposes no facts at all.
    if (context.numericFacts.length) {
        context.evidence.push({ id: 'selected_period', source: 'page_filters',
            label: 'Selected report period', path: normalized.page.path, month: filters.month });
        context.numericFacts.push({ id: 'selected_period_label', label: 'Selected report period',
            value: null, formattedValue: formatAiMonthLabel(filters.month), unit: 'text', evidenceId: 'selected_period' });
        context.numericFacts.push(...entityNames);
    }
    if (omittedIncomplete > 0 || context.evidence.some((item) => item.metric && !item.metric.coverage)) {
        context.limitations.push('Unavailable, stale, partial, pre-opening and not-trading evidence is not zero. Actuals, achievement and effort calculations are withheld where the source cannot verify them.');
    }
    context.limitations.push('No customer list, conversion rate, working-day calendar or verified average bill was retrieved on this page. Do not invent customer recommendations or call-count forecasts.');
    return context;
};
