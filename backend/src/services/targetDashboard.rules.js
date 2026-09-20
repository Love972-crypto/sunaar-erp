/** Display-only assembly. Incentive and payout calculations do not use this module. */
import { dateOnly } from '../utils/dateOnly.js';
export const dashboardNumber = (value) => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const percent = (actual, target) => actual != null && target > 0 ? Math.round(actual / target * 1000) / 10 : null;
const isoInstant = (value) => {
    if (value == null || value === '') return null;
    const time = new Date(value).getTime();
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
};

/* Target actuals are always the whole showroom (all RSOs), whoever is viewing.
   Owner decision OQ-13 (fifth batch): an RSO ('user' role) sees their own
   figures in full plus their own showroom's total, labelled "Showroom total";
   never another showroom and never another RSO's line. The selection limits
   stores to the viewer's showrooms and getDashboard keeps only their own RSO
   line, so the only showroom-wide figures an RSO sees carry this label. */
export const STORE_ACTUAL_SCOPE = 'showroom_total';
export const STORE_ACTUAL_SCOPE_LABEL = 'Showroom total (all RSOs)';
/* The canonical four sales buckets for a showroom's selected-window actuals. */
export const CATEGORY_ACTUAL_KEYS = Object.freeze(['gold_plain', 'diamond', 'pjws', 'others']);
/* The five disjoint reporting buckets (W8-06): Others without unmapped lines,
   and Unclassified (no main category) on its own. They add up to the sale
   actual; `category_actuals` keeps the four canonical buckets. */
export const CATEGORY_BUCKET_KEYS = Object.freeze([...CATEGORY_ACTUAL_KEYS, 'unclassified']);

/* Ratio targets are computed in SQL over NUMERIC (ROUND(param × sale ÷ 100, 0))
   and handed in by this key. This module never multiplies money. */
export const ratioTargetKey = (branchId, headSlug, tier) => `${Number(branchId)}|${headSlug}|${Number(tier)}`;

/** A showroom counts for a target month once it has opened before the month ends. */
export const storeEligibleForMonth = (branch, month) => {
    const [year, monthNumber] = String(month).slice(0, 7).split('-').map(Number);
    const nextMonth = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
    const activeSince = dateOnly(branch?.active_since);
    return activeSince != null && activeSince < nextMonth;
};

/* Kitty is a monthly source with its own tables. Its figures are shown beside
   sales and are never added to Total Sales. Field meanings not yet confirmed by
   the owner keep their JewelDB source names. */
export const KITTY_SOURCES = Object.freeze({ kitty: 'kitty.monthly_performance', collection: 'collections.daily_performance' });
export const KITTY_SOURCE_FIELDS = Object.freeze({
    grossNewValue: 'NEWVALUE (new_value_total)',
    newAccounts: 'NEWACC (new_acc_total)',
    preMaturedValue: 'PREVALUE (pre_value_total)',
    preMaturedAccounts: 'PREACC (pre_acc_total)',
    netValue: 'NEWVALUE − PREVALUE (net_value_total)',
    netAccounts: 'NEWACC − PREACC (net_acc_total)',
    collectionValue: 'COLLECTION − NEW_ENROLLMENT (collection_value)',
});

/** One Kitty summary (a showroom or a whole selection) from its strict SQL
 *  aggregates. No source row means no figure (null), never 0; an unknown
 *  amount in any row is already null from SQL. */
export function kittySummaryOf({ kitty = null, collection = null, kittyStatus = 'ok', collectionStatus = 'ok' } = {}) {
    const kittyObserved = kittyStatus === 'ok' && Number(kitty?.source_rows) > 0;
    const collectionObserved = collectionStatus === 'ok' && Number(collection?.source_rows) > 0;
    const field = (name) => kittyObserved ? dashboardNumber(kitty[name]) : null;
    return {
        grossNewValue: field('gross_new_value'),
        newAccounts: field('new_accounts'),
        preMaturedValue: field('pre_matured_value'),
        preMaturedAccounts: field('pre_matured_accounts'),
        netValue: field('net_value'),
        netAccounts: field('net_accounts'),
        collectionValue: collectionObserved ? dashboardNumber(collection.collection_value) : null,
        observed: kittyObserved,
        collectionObserved,
        sourceRows: kittyObserved ? Number(kitty.source_rows) : 0,
        collectionSourceRows: collectionObserved ? Number(collection.source_rows) : 0,
        syncedAt: kittyObserved ? isoInstant(kitty.synced_at) : null,
        collectionSyncedAt: collectionObserved ? isoInstant(collection.synced_at) : null,
        status: { kitty: kittyStatus, collection: collectionStatus },
        headline: 'grossNewValue',
        granularity: 'month',
        includedInTotalSales: false,
        sources: { ...KITTY_SOURCES },
        sourceFields: { ...KITTY_SOURCE_FIELDS },
        linkedInvoiceSales: { available: false, reason: 'source_not_configured' },
    };
}

export function buildStoreDashboardRows({ month, roster, targets, storeActuals, kittyActuals,
    kittySummaries = new Map(), kittyStatus = { kitty: 'ok', collection: 'ok' }, ratioTargets = new Map() }) {
    const byBranch = new Map(roster.map((branch) => {
        const id = Number(branch.id);
        const activeSince = dateOnly(branch.active_since);
        const eligible = storeEligibleForMonth(branch, month);
        const saleObserved = eligible && storeActuals.has(id);
        const kittyObserved = eligible && kittyActuals.has(id);
        const actuals = storeActuals.get(id);
        const heads = Object.fromEntries(['sale', 'diamond', 'antique', 'kitty'].map((slug) => {
            const observed = slug === 'kitty' ? kittyObserved : saleObserved;
            const actual = observed ? dashboardNumber(slug === 'kitty' ? kittyActuals.get(id) : actuals?.[slug]) : null;
            return [slug, {
                method: null, param: null, is_ratio: false, target: null, actual,
                actual_ratio: null, achievement_pct: null, pending: false,
                state: 'not-set', coverage: observed, tiers: [],
                base_tier: null, base_target: null, base_achievement_pct: null, base_is_ratio: false, base_param: null,
                actual_unit: 'INR', target_unit: 'INR', param_unit: null,
            }];
        }));
        const coverage = saleObserved || kittyObserved;
        /* Selected-window category actuals of an observed showroom; a showroom
           without observed lines has no figures (null), never zeros. */
        const categoryActuals = Object.fromEntries(CATEGORY_ACTUAL_KEYS.map((key) =>
            [key, saleObserved ? dashboardNumber(actuals?.categories?.[key]) : null]));
        const unclassified = saleObserved ? {
            value: dashboardNumber(actuals?.unclassified?.value),
            pieces: dashboardNumber(actuals?.unclassified?.pieces),
            included_in: 'others',
        } : null;
        const categoryBuckets = saleObserved
            ? Object.fromEntries(CATEGORY_BUCKET_KEYS.map((key) => [key, dashboardNumber(actuals?.buckets?.[key])]))
            : null;
        const kitty = eligible && kittySummaries.has(id)
            ? kittySummaries.get(id)
            : kittySummaryOf({ kittyStatus: kittyStatus.kitty, collectionStatus: kittyStatus.collection });
        return [id, {
            branch_id: id, branch_code: branch.code, branch_name: branch.name,
            active_since: activeSince, state: 'not-set', has_actuals: coverage, coverage,
            coverage_state: activeSince == null ? 'registered' : !eligible ? 'not_open' : coverage ? 'data_present' : 'missing',
            scope: STORE_ACTUAL_SCOPE,
            sources: { sale: { observed: saleObserved }, kitty: { observed: kittyObserved, granularity: 'month' } },
            heads,
            category_actuals: categoryActuals,
            category_unclassified: unclassified,
            category_buckets: categoryBuckets,
            kitty,
        }];
    }));

    for (const saved of targets) {
        const branch = byBranch.get(Number(saved.branch_id));
        const head = branch?.heads[saved.head_slug];
        if (!head) continue; // Stale/inactive/out-of-scope targets never create roster rows.
        const isRatio = saved.method === 'ratio_of_total_sale';
        const param = dashboardNumber(saved.param);
        const totalSale = branch.heads.sale.actual;
        /* A ratio target exists only when SQL resolved it from a known sale actual. */
        const target = isRatio
            ? (param == null || totalSale == null ? null
                : dashboardNumber(ratioTargets.get(ratioTargetKey(branch.branch_id, saved.head_slug, saved.tier))))
            : dashboardNumber(saved.resolved_value);
        const tier = {
            tier: saved.tier, method: saved.method, param, is_ratio: isRatio, target,
            actual: head.actual, actual_ratio: isRatio ? percent(head.actual, totalSale) : null,
            achievement_pct: percent(head.actual, target),
        };
        head.tiers.push(tier);
        head.state = 'set';
        branch.state = 'set';
    }

    for (const branch of byBranch.values()) {
        for (const head of Object.values(branch.heads)) {
            const tiers = [...head.tiers].sort((a, b) => a.target == null || b.target == null
                ? Number(a.tier) - Number(b.tier) : a.target - b.target || Number(a.tier) - Number(b.tier));
            const met = (tier) => head.actual != null && tier.target > 0 && head.actual >= tier.target;
            const active = tiers.find((tier) => !met(tier)) || tiers.at(-1);
            head.tiers = tiers;
            head.tier_count = tiers.length;
            head.tiers_met = head.actual == null ? null : tiers.filter(met).length;
            head.active_tier = active?.tier ?? null;
            if (active) {
                for (const field of ['method', 'param', 'is_ratio', 'target', 'actual_ratio', 'achievement_pct']) head[field] = active[field];
                head.param_unit = head.is_ratio ? 'percent' : 'INR';
            }
            /* The base tier is the first saved tier (lowest tier number). Overall
               achievement sums base targets for every showroom (owner decision
               OQ-13); higher tiers matter only on incentive screens. */
            const base = tiers.reduce((first, tier) => first == null || Number(tier.tier) < Number(first.tier) ? tier : first, null);
            if (base) {
                head.base_tier = base.tier;
                head.base_target = base.target;
                head.base_achievement_pct = base.achievement_pct;
                head.base_is_ratio = base.is_ratio;
                head.base_param = base.param;
            }
        }
    }
    return [...byBranch.values()].sort((a, b) => (a.branch_code || '').localeCompare(b.branch_code || ''));
}
