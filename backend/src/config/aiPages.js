/* Explicit assistant pages. This is an allowlist, not a route-prefix permission.
   Guidance pages never retrieve business records. Keep both UI and API gates. */
import { createHash } from 'node:crypto';
import { empCodeKey } from '../utils/rso.js';

const CORE = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'];
const STAFF = [...CORE, 'inventory'];
const ADMINS = ['super_admin', 'admin'];
const CEO = ['super_admin'];
const STOCK = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory'];
const SUPPLY = ['super_admin', 'admin', 'inventory'];
const ORDERS = [...SUPPLY, 'branch_manager', 'manager', 'floor_manager'];
const CATEGORIES = ['gold-plain', 'diamond', 'pjws', 'other'];
const MAINS = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const fail = (message, status = 400, code = 'AI_CONTEXT_INVALID') => {
    throw Object.assign(new Error(message), { status, code, expose: true });
};
const page = (key, title, path, roles, guidance, params = {}) => Object.freeze({
    key, title, path, roles: Object.freeze(roles), mode: 'guidance', guidance: Object.freeze(guidance),
    params: Object.freeze(params), questions: Object.freeze(['Explain this page.', 'What should I check next?']),
});

export const AI_PAGES = Object.freeze([
    Object.freeze({ ...page('targets.achievement', 'Achievement', '/sales/achievement', CORE, [
        'Read the selected month and tab before interpreting achievement. An unset target is not a missed target.',
        'Sale, Diamond and Antique actuals use signed net sale values. Kitty achievement uses gross new enrolment value; collection is separate.',
        'A showroom mix-percentage target is measured against actual total sales. Daily-effort scenarios are only for absolute rupee targets.',
    ]), mode: 'live', questions: Object.freeze(['Explain my target progress.', 'How much daily sales effort is needed?', 'Explain the calculation.']) }),
    page('home.dashboard', 'Dashboard', '/dashboard', CORE, ['Use the dashboard to identify the period and permitted showroom summary, then open the relevant sales or operational page.', 'Check source freshness before comparing performance.']),
    page('sales.dashboard', 'Sales', '/sales/dashboard', CORE, ['Apply the date and showroom filters before comparing sales, bills and category mix.', 'Returns reduce signed net sales. A bill count is not a count of customers or calls.']),
    page('sales.audit', 'Sales audit', '/sales/audit', ADMINS, ['Review the affected sales attribution and recorded changes before marking an audit item reviewed.', 'An attribution change is an investigation signal, not proof of misconduct.']),
    page('sales.vendor-turn', 'Vendor turn', '/sales/vendor-turn', ADMINS, ['Review sell-through alongside remaining stock, ageing and the relationship period.', 'The current vendor-turn metric is a review signal and does not prove which vendor caused a sales result.']),
    page('sales.what-is-sold', 'What Is Sold', '/sales/what-is-sold', SUPPLY, ['Check the selected closed sales period and source readiness before reviewing replacement eligibility.', 'Use the existing replenishment workflow to review vendor mapping, pending commitments and order status.']),
    page('sales.incentive', 'Incentive payout', '/sales/incentive', CORE, ['Use the selected month and its configured slabs, gates and scoring breakdown.', 'Kitty gross achievement and its net incentive base are different. A finalized payout is distinct from a live calculation.']),
    page('sales.rso', 'RSO sales', '/sales/rso/:name', CORE, ['Read the selected representative and date range. Employee-code identity matters when staff move showrooms.', 'Compare net sales, bills and category mix within the permitted scope.'], { name: 'text' }),
    page('sales.branch', 'Showroom sales', '/sales/branch/:code', CORE, ['Check the showroom and period before reading its sales breakdown.', 'Compare only comparable trading periods; missing or pre-opening data is not zero sales.'], { code: 'text' }),
    page('sales.category', 'Category sales', '/sales/:cat', CORE, ['Read the chosen category and date range together.', 'Keep diamond carat and gold weight units separate when interpreting the category.'], { cat: CATEGORIES }),
    page('stock.dashboard', 'Stock', '/stock/dashboard', STOCK, ['Check the snapshot date and source coverage before reviewing stock age or concentration.', 'Review stock alongside norms and open commitments before proposing replenishment.']),
    page('stock.daily-ledger', 'Daily stock ledger', '/stock/daily-ledger', CEO, ['The ledger reconciles opening stock, movements and closing stock for a trading day.', 'An unmatched stock exit requires investigation; it is not confirmed loss.']),
    page('stock.norms', 'Product norms', '/stock/norms/:main', STOCK, ['Compare configured slab pieces with available stock and open-order commitments.', 'Norm weight uses configured slab average weight. An unset average must be completed before relying on norm-weight guidance.'], { main: MAINS }),
    page('stock.category-norms', 'Category norms', '/stock/cat-norms/:main', STOCK, ['Read the selected snapshot and category before comparing actuals and norms.', 'Configured slab averages and piece norms determine automatic product weight or carat norms.'], { main: MAINS }),
    page('stock.category', 'Category stock', '/stock/:cat', STOCK, ['Review the selected category and snapshot date, then inspect ageing, products and permitted showrooms.', 'Missing branch coverage must remain distinct from zero stock.'], { cat: CATEGORIES }),
    page('crm.dashboard', 'Customer dashboard', '/crm/dashboard', CEO, ['Distinguish customer registration from evidence of purchasing.', 'First observed purchase means first in retained history, not necessarily the first purchase ever.']),
    page('crm.mis', 'Customer MIS', '/crm/customer-mis', CEO, ['Use the selected customer cohort, period and owner filters consistently.', 'Customer ownership is not necessarily the representative credited on each bill. Missing financial history cannot prove no purchases.']),
    page('crm.conversion', 'Customer conversion', '/crm/conversion', CEO, ['Check the cohort definition and financial source coverage before interpreting conversion.', 'A registration and a purchase are different events.']),
    page('crm.non-conversion', 'Customer non-conversion', '/crm/non-conversion', CEO, ['Confirm the period and source completeness before interpreting absent purchase evidence.', 'Do not describe a customer as uninterested merely because linked purchases are absent.']),
    page('crm.returns', 'Customer returns', '/crm/returns', CEO, ['Separate full and partial returns and check the report date basis.', 'A return is recorded activity; its cause requires verified customer or operational evidence.']),
    page('crm.customer', 'Customer profile', '/crm/customer/*', CEO, ['Use the customer profile to review observed purchases, account state and recorded activity.', 'Kitty scheduled dues are estimates unless receipt-level evidence is explicitly available.'], { '*': 'customer' }),
    page('crm.scheme-calling', 'Scheme calling', '/crm/scheme-calling', CORE, ['Check the cycle month, due status and existing callback before contacting an assigned customer.', 'Record the actual call outcome in the existing form. Prior-month records are read-only; promised payments are not confirmed collections.']),
    page('crm.celebrations', 'Celebrations', '/crm/celebrations', CORE, ['Check the occasion and existing call status to avoid repeating contact.', 'Use the recorded outcome. Date corrections and wishing permissions follow the existing role rules.']),
    page('crm.data-fill', 'Data fill rate', '/crm/data-fill', CORE, ['Review which customer fields are missing or invalid within the permitted scope.', 'Completing a field requires verified information, not a guessed value.']),
    page('crm.references', 'Customer references', '/customer-references', CORE, ['Check the permitted referral register and validate the customer details before recording a referral.', 'A referral alone does not establish purchase intent or a completed sale.']),
    page('crm.reviews', 'Google reviews', '/google-reviews', CORE, ['Read the review and assignment context before deciding the next response.', 'Review assignment and editing follow the existing role permissions.']),
    page('payments.view', 'Payments', '/payments/:view', CEO, ['Use the selected payment view and date range before interpreting collections or returns.', 'Check the existing reconciliation and bill detail; payment mode totals and sales values can use different accounting bases.'], { view: ['dashboard', 'gep', 'sls', 'advance', 'booking', 'customer-order', 'others'] }),
    page('orders.advance', 'Advance orders', '/advance-orders', STAFF, ['Check the source order status and fulfilment stage before identifying the permitted next step.', 'Use existing order actions for receiving, dispatch or delivery; the assistant does not change order status.']),
    page('vendors.list', 'Vendors', '/vendors/list', SUPPLY, ['Use the vendor register to review the supplier details and permitted management actions.']),
    page('vendors.approval', 'Product approvals', '/vendors/approval-queue', SUPPLY, ['Review product information and existing approval requirements before using the approval workflow.']),
    page('vendors.dashboard', 'Vendor orders dashboard', '/vendors/dashboard', SUPPLY, ['Review order stages and outstanding commitments before following up with a vendor.']),
    page('vendors.products', 'Vendor catalogue', '/vendors/products', ORDERS, ['Check the selected product, availability and permitted showroom before preparing an order.', 'Stock and open commitments consume norm capacity; use the existing capacity feedback.']),
    page('vendors.orders', 'Vendor orders', '/vendors/orders', ORDERS, ['Read the order status and permitted showroom scope before reviewing pending work.']),
    page('vendors.order', 'Vendor order detail', '/vendors/orders/:id', ORDERS, ['Review the order lines, status and remaining quantities before using an existing action.', 'Receiving stock and cancelling quantities are separate workflow actions.'], { id: 'id' }),
    page('training.manage', 'Manage training', '/training/manage', ADMINS, ['Check the source resource, topic and publication state before making it available to staff.', 'Published resources are tied to their verified source revision.']),
    page('training.reports', 'Training reports', '/training/reports', ADMINS, ['Review the chosen period and recorded engagement sessions.', 'Time spent viewing is not proof of understanding or completion of an assessment.']),
    page('training.resource', 'Training resource', '/training/:resourceId', STAFF, ['Use the published resource to learn and review the relevant section.', 'The assistant has not read the lesson media or a transcript in this pilot and cannot quote or summarize unseen lesson content.'], { resourceId: 'id' }),
    page('training.library', 'Training library', '/training', STAFF, ['Find published material by topic or resource type.', 'A resource title or description is not a transcript or the full lesson.']),
    ...['dashboard', 'branches', 'users', 'staff', 'categories', 'activity'].map((name) =>
        page(`org.${name}`, `Organisation ${name}`, `/org/${name}`, ADMINS, ['Use the existing organisation page and role permissions for this workflow.', 'Confirm the selected account or master record before using any action; chat does not modify records.'])),
    page('org.admins', 'Admin accounts', '/org/admins', CEO, ['Admin-account management is restricted to Super Admin.', 'Use the existing account workflow; never share passwords or access tokens in chat.']),
    page('org.whatsapp', 'WhatsApp integration', '/org/integrations/whatsapp', ADMINS, ['Review integration status using the existing page.', 'Do not paste access tokens or app secrets into chat. Sending customer messages is outside this assistant pilot.']),
    page('reports.catalog', 'Reports', '/reports', CEO, ['Choose the appropriate report and validate its dates before reading the result.', 'The assistant does not run source reports or refresh pipelines in this pilot.']),
    ...[
        ['showroom', 'Showroom targets', '/targets/set/showroom'], ['rso', 'RSO targets', '/targets/set/rso'],
        ['kitty', 'Kitty schemes', '/targets/kitty'], ['incentive', 'RSO incentive settings', '/targets/incentive'],
        ['staff-incentive', 'Staff incentive settings', '/targets/staff-incentive'], ['scoring', 'Scoring settings', '/targets/scoring'],
    ].map(([key, title, path]) => page(`targets.${key}`, title, path, ADMINS, [
        'Select the intended month and inspect the existing scheme before editing its configuration.',
        'Use the existing save and lock workflow. The assistant cannot change targets, salaries, rates or scoring settings.',
    ])),
]);

const PAGE_MAP = new Map(AI_PAGES.map((entry) => [entry.key, entry]));
const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const boundedText = (value, max, label) => {
    if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) fail(`Invalid ${label}.`);
    return value.trim();
};
const positiveId = (value) => /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0;

/** This validates a freshly loaded actor; it never trusts a browser role. */
export const normalizeAiActor = (actor) => {
    if (!actor || !STAFF.includes(actor.role) || !['admin', 'employee'].includes(actor.account_type)
        || actor.is_active === false || !positiveId(actor.sub ?? actor.id)
        || (actor.sub != null && actor.id != null && String(actor.sub) !== String(actor.id))
        || (ADMINS.includes(actor.role) !== (actor.account_type === 'admin'))) {
        fail('AI assistance is not available for this account.', 403, 'AI_FORBIDDEN');
    }
    if (actor.branch_ids != null && (!Array.isArray(actor.branch_ids) || actor.branch_ids.length > 200
        || actor.branch_ids.some((id) => !positiveId(id)))) fail('Account scope is invalid.', 403, 'AI_FORBIDDEN');
    return {
        account_type: actor.account_type, sub: String(actor.sub ?? actor.id), role: actor.role,
        branch_ids: [...new Set((actor.branch_ids || []).map(Number))].sort((a, b) => a - b),
        emp_code: actor.emp_code == null ? null : String(actor.emp_code),
    };
};

const normalizeFilters = (entry, input) => {
    if (!plainObject(input)) fail('Page filters must be an object.');
    if (entry.mode === 'live') {
        const allowed = ['month', 'tab', 'search', 'selectedEntity'];
        if (Object.keys(input).some((key) => !allowed.includes(key))) fail('Unsupported page filter.');
        const month = boundedText(input.month, 7, 'month');
        if (!/^(20\d{2})-(0[1-9]|1[0-2])$/.test(month)) fail('Choose a month in YYYY-MM format.');
        const tab = input.tab ?? 'showrooms';
        if (!['showrooms', 'rsos'].includes(tab)) fail('Invalid Achievement tab.');
        const search = boundedText(input.search ?? '', 120, 'search');
        let selectedEntity = null;
        if (input.selectedEntity != null) {
            const selected = input.selectedEntity;
            if (!plainObject(selected) || Object.keys(selected).some((key) => !['type', 'id'].includes(key))) fail('Invalid selected entity.');
            const type = tab === 'showrooms' ? 'showroom' : 'rso';
            const id = boundedText(selected.id, 48, 'selected entity');
            if (selected.type !== type || (type === 'showroom' ? !positiveId(id) : !/^E:[1-9]\d{0,14}$/.test(id))) fail('Invalid selected entity.');
            selectedEntity = { type, id: type === 'showroom' ? String(Number(id)) : id };
        }
        return { month, tab, search, selectedEntity };
    }
    if (Object.keys(input).some((key) => key !== 'routeParams')) fail('This page supports guidance only.');
    const params = input.routeParams ?? {};
    if (!plainObject(params) || Object.keys(params).some((key) => !Object.hasOwn(entry.params, key))) fail('Invalid page parameters.');
    const routeParams = {};
    for (const [key, rule] of Object.entries(entry.params)) {
        const value = boundedText(params[key], 180, 'page parameter');
        if (!value || (Array.isArray(rule) && !rule.includes(value))
            || (rule === 'id' && !positiveId(value))
            || (rule === 'customer' && !/^[1-9]\d*\/[^/]{1,120}$/.test(value))
            || (rule === 'text' && (value.includes('/') || value === '.' || value === '..'))) fail('Invalid page parameter.');
        routeParams[key] = value;
    }
    return Object.keys(routeParams).length ? { routeParams } : {};
};

export const listAiPages = (actor) => {
    const identity = normalizeAiActor(actor);
    return AI_PAGES.filter((entry) => entry.roles.includes(identity.role)).map(({ key, title, path, mode, questions }) => ({
        pageKey: key, title, path, mode, questions: [...questions],
    }));
};

export const normalizeAiPageContext = ({ actor, pageKey, filters = {} } = {}) => {
    const identity = normalizeAiActor(actor);
    const entry = typeof pageKey === 'string' ? PAGE_MAP.get(pageKey) : null;
    if (!entry || !entry.roles.includes(identity.role)) fail('AI assistance is not available on this page.', 403, 'AI_PAGE_FORBIDDEN');
    const normalized = normalizeFilters(entry, filters);
    const ownRsoKey = identity.role === 'user' ? empCodeKey(identity.emp_code) : null;
    if (identity.role === 'user' && normalized.selectedEntity?.type === 'rso'
        && (!ownRsoKey || normalized.selectedEntity.id !== ownRsoKey)) {
        fail('The selected record is outside your access.', 403, 'AI_FORBIDDEN');
    }
    if (!ADMINS.includes(identity.role) && normalized.selectedEntity?.type === 'showroom'
        && !identity.branch_ids.includes(Number(normalized.selectedEntity.id))) fail('The selected record is outside your access.', 403, 'AI_FORBIDDEN');
    let path = entry.path;
    for (const [key, value] of Object.entries(normalized.routeParams || {})) {
        path = path.replace(key === '*' ? '*' : `:${key}`, key === '*'
            ? value.split('/').map(encodeURIComponent).join('/') : encodeURIComponent(value));
    }
    const contextKey = createHash('sha256').update(JSON.stringify({ identity, pageKey: entry.key, filters: normalized })).digest('hex');
    return {
        page: { key: entry.key, title: entry.title, path, mode: entry.mode }, filters: normalized,
        scope: { role: identity.role, branchIds: ADMINS.includes(identity.role) ? null : identity.branch_ids,
            ownRsoOnly: identity.role === 'user', ownRsoKey },
        contextKey, guidance: [...entry.guidance],
    };
};
