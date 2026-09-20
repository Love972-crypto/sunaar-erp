import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import ReactDOMServer from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    createAppQueryClient, queryClient as appQueryClient, invalidateOrderCapacityViews,
    DRAFT_QUERY_PREFIXES, ORDER_CAPACITY_QUERY_PREFIXES,
} from '../src/api/queryClient.js';
import { useOrgDirectoryDraft, orgDirectoryDraftKey } from '../src/pages/org/useOrgDirectoryDraft.js';

// W3-03 / BUGF-03 and RCPT-19. Synthetic values only; no network, no database.
const SIX_MINUTES = 6 * 60_000;
const FIVE_MINUTES = 5 * 60_000;
const actorKey = 'admin:999999:super_admin';
const blankForm = () => ({ emp_code: '', full_name: '', staff_role: 'other_staff', branch_id: '', is_active: 'true' });
const emptyDraft = () => ({ drawer: { open: false, editing: null }, form: blankForm(), baseline: blankForm(), dirty: false });
const sanitizeDraft = (state) => {
    const form = { ...blankForm(), ...state.form };
    const baseline = { ...blankForm(), ...state.baseline };
    const drawer = { open: Boolean(state.drawer?.open), editing: state.drawer?.editing || null };
    return { drawer, form, baseline, dirty: drawer.open && JSON.stringify(form) !== JSON.stringify(baseline) };
};

/* Render the real hook once and let the component go away. A server render runs
   no effects and never subscribes, which is exactly a page that has been left:
   the query exists with no observers, so only gcTime decides its fate. */
const mountDirectoryDraft = (client, directory) => {
    let session = null;
    const Probe = () => { session = useOrgDirectoryDraft(actorKey, directory, emptyDraft, sanitizeDraft); return null; };
    ReactDOMServer.renderToStaticMarkup(React.createElement(QueryClientProvider, { client }, React.createElement(Probe)));
    return session;
};

test('a useOwnedDraft directory draft outlives six idle minutes after its page unmounts; the old observer-less write does not', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    // Only the cache default is set here, so the hook's own observer options are what is under test.
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: FIVE_MINUTES } } });
    try {
        const draft = mountDirectoryDraft(client, 'staff');
        assert.equal(draft.update({ drawer: { open: true, editing: null }, form: { full_name: 'Synthetic draft', emp_code: 'QA001', branch_id: '7' } }), true);
        const legacyKey = ['org', 'staff-draft', actorKey];
        client.setQueryData(legacyKey, { form: { full_name: 'Legacy draft' } });

        t.mock.timers.tick(SIX_MINUTES);

        const kept = client.getQueryData(orgDirectoryDraftKey(actorKey, 'staff'));
        assert.equal(kept?.form.full_name, 'Synthetic draft', 'the owned draft is still cached after six idle minutes');
        assert.equal(kept.dirty, true);
        assert.equal(client.getQueryData(legacyKey), undefined, 'a setQueryData-only draft is collected after 5 minutes (timers really ran)');

        const returned = mountDirectoryDraft(client, 'staff');
        assert.equal(returned.state.form.full_name, 'Synthetic draft', 'returning to the page restores the typed name');
        assert.equal(returned.state.drawer.open, true);

        client.clear(); // what logout, login and a hostile session switch call
        assert.equal(client.getQueryData(orgDirectoryDraftKey(actorKey, 'staff')), undefined, 'sign-out still clears the draft');
    } finally { client.clear(); }
});

test('the app client never collects draft prefixes, even with no observer and after a remove-then-write', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const client = createAppQueryClient();
    try {
        const drafts = [
            orgDirectoryDraftKey(actorKey, 'staff'),
            orgDirectoryDraftKey(actorKey, 'branches'),
            orgDirectoryDraftKey(actorKey, 'categories'),
            ['targets', 'incentive-draft', actorKey, '2026-09'],
        ];
        const ordinary = ['vendors', 'orders', { page: 1 }];
        drafts.forEach((key, index) => client.setQueryData(key, { cfg: { index }, baseline: { index: -1 } }));
        client.setQueryData(ordinary, { data: [] });

        t.mock.timers.tick(SIX_MINUTES);
        for (const key of drafts) assert.ok(client.getQueryData(key), `${JSON.stringify(key)} survives six idle minutes`);
        assert.equal(client.getQueryData(ordinary), undefined, 'ordinary unmounted data keeps its 5-minute collection');

        // The pre-fix SetRsoIncentive pattern: removal, then a fresh write with no observer attached yet.
        const incentive = drafts[3];
        client.removeQueries({ queryKey: incentive, exact: true });
        client.setQueryData(incentive, { cfg: { rewritten: true }, baseline: {} });
        t.mock.timers.tick(SIX_MINUTES);
        assert.deepEqual(client.getQueryData(incentive)?.cfg, { rewritten: true });

        client.clear();
        for (const key of drafts) assert.equal(client.getQueryData(key), undefined, 'sign-out clears every draft');
    } finally { client.clear(); }
});

test('the shared app client carries the draft defaults and keeps the ordinary cache window', () => {
    for (const prefix of DRAFT_QUERY_PREFIXES) {
        const defaults = appQueryClient.getQueryDefaults([...prefix, actorKey, 'any']);
        assert.equal(defaults.gcTime, Infinity, `${prefix.join('/')} is never collected`);
    }
    assert.equal(appQueryClient.getQueryDefaults(['vendors', 'orders']).gcTime, undefined);
    assert.equal(appQueryClient.getDefaultOptions().queries.gcTime, FIVE_MINUTES);
    assert.equal(appQueryClient.getDefaultOptions().queries.staleTime, 60_000);
});

test('invalidateOrderCapacityViews marks the norm allowance and stock norm views stale, and nothing else', async () => {
    const client = createAppQueryClient();
    try {
        const capacity = [
            ['vendors', 'norm-options', 999999, 'super_admin', [4], 4, 7, 1],
            ['stock', 'norm-shortages', { cat: 'gold-plain', date: '2026-09-14', page: 1, perPage: 15, q: '' }],
            ['stock', 'norm-coverage', { cat: 'gold-plain' }],
            /* The above-norm (norm-overages) report, exactly as
               BelowProductNormSection builds it: under the norm-coverage
               prefix, so order actions refresh its Incoming and Exposure. */
            ['stock', 'norm-coverage', 'norm-overages', { cat: 'gold-plain', date: '2026-09-14', page: 1, perPage: 15, q: '' }],
        ];
        const unrelated = [
            ['vendors', 'orders', { page: 1 }],
            /* A stock view order actions must never touch (StockDashboard). */
            ['stock', 'overview', { date: '2026-09-14' }],
            orgDirectoryDraftKey(actorKey, 'staff'),
        ];
        for (const key of [...capacity, ...unrelated]) client.setQueryData(key, { value: 1 });
        assert.deepEqual(ORDER_CAPACITY_QUERY_PREFIXES.map((prefix) => prefix.join('/')), ['vendors/norm-options', 'stock/norm-shortages', 'stock/norm-coverage']);

        await invalidateOrderCapacityViews(client);
        for (const key of capacity) assert.equal(client.getQueryState(key).isInvalidated, true, `${key.slice(0, -1).join('/')} refetches on next use`);
        for (const key of unrelated) assert.equal(client.getQueryState(key).isInvalidated, false, `${key.slice(0, 2).join('/')} is untouched`);
    } finally { client.clear(); }

    // Without an argument the helper acts on the app singleton the pages use.
    const key = ['vendors', 'norm-options', 1, 'inventory', [], 4, 7, 1];
    try {
        appQueryClient.setQueryData(key, { capacity: { allowance: 10 } });
        await invalidateOrderCapacityViews();
        assert.equal(appQueryClient.getQueryState(key).isInvalidated, true);
    } finally { appQueryClient.clear(); }
});
