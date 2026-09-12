import test from 'node:test';
import assert from 'node:assert/strict';
import { assertAiIdentity, currentAiActor, createRequireAiActor } from '../src/middleware/aiActor.middleware.js';
import { createGeminiClient, getAiProviderStatus, projectGeminiContext, validateGroundedAnswer } from '../src/services/gemini.service.js';
import { createAiAssistant, validateAiChatInput } from '../src/services/aiAssistant.service.js';
import { buildAiContext } from '../src/services/aiContext.service.js';

const actor = { sub: 19, account_type: 'employee', role: 'user', branch_ids: [2, 5], emp_code: '17' };
const account = { id: 19, account_type: 'employee', role: 'user', branch_ids: [5, 2], emp_code: '17', is_active: true, password_hash: 'not-for-provider', email: 'private@example.invalid' };
const env = { GEMINI_API_KEY: 'test-only-key', GEMINI_MODEL: 'gemini-test-model' };
const context = {
    contextKey: 'scoped-context', page: { key: 'targets.achievement', mode: 'live' },
    evidence: [{ id: 'target', label: 'Monthly target' }], calculations: [{ id: 'effort' }],
    numericFacts: [{ id: 'target.remaining', label: 'Remaining target', formattedValue: '₹1,234', value: 1234, evidenceId: 'target' }],
};
const validAnswer = { summary: 'Remaining target is {{fact:target.remaining}}.', steps: ['Review your permitted sales opportunities.'], encouragement: 'Make steady progress.', evidenceIds: ['target'], calculationIds: ['effort'] };
const jsonResponse = (value, options) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' }, ...options });
const responseFor = (answer = validAnswer) => jsonResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(answer) }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 25 } });

test('AI actor is refreshed, strictly projected and accepts equivalent branch ordering', () => {
    assert.deepEqual(currentAiActor(actor, account), actor);
    assert.equal(currentAiActor(actor, account).password_hash, undefined);
    assert.equal(currentAiActor(actor, account).email, undefined);
    assert.ok(Object.isFrozen(currentAiActor(actor, account).branch_ids));
});

test('AI access rejects disabled/deleted accounts, role drift, branch drift and employee reassignment', () => {
    for (const changed of [null, { ...account, is_active: false }, { ...account, role: 'manager' }, { ...account, branch_ids: [7] }, { ...account, emp_code: '18' }]) {
        assert.throws(() => currentAiActor(actor, changed), (error) => [401, 403].includes(error.status));
    }
});

test('reset-purpose, external and incomplete identities are denied before account lookup', async () => {
    for (const claims of [{ ...actor, purpose: 'pwd_reset' }, { ...actor, account_type: 'vendor', role: 'vendor' }, { ...actor, sub: undefined }, { ...actor, role: 'super_admin' }]) {
        let queried = false;
        const middleware = createRequireAiActor({ findAccount: async () => { queried = true; return account; } });
        const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
        await middleware({ user: claims }, res, () => assert.fail('must not authorize'));
        assert.equal(queried, false);
        assert.ok([401, 403].includes(res.code));
    }
    assert.throws(() => assertAiIdentity({ ...actor, account_type: 'admin' }));
});

test('identity database failures produce safe errors without underlying details', async () => {
    const middleware = createRequireAiActor({ findAccount: async () => { throw new Error('postgres password=secret'); } });
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await middleware({ user: actor }, res, () => assert.fail());
    assert.equal(res.code, 503);
    assert.equal(res.body.code, 'AI_IDENTITY_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(res.body), /password|secret/);
});

test('provider requires configured model/key, keeps key out of request body and disables tools and storage', async () => {
    assert.deepEqual(getAiProviderStatus({}), { enabled: true, configured: false, available: false });
    assert.equal(getAiProviderStatus({ ...env, AI_ENABLED: 'false' }).available, false);
    assert.equal(getAiProviderStatus({ ...env, GEMINI_MODEL: '../unexpected' }).configured, false);
    let called = false;
    await assert.rejects(createGeminiClient({ env: {}, fetchImpl: async () => { called = true; } }).generateAnswer({ context, message: 'Explain.' }), { code: 'AI_NOT_CONFIGURED' });
    assert.equal(called, false);
    const client = createGeminiClient({ env, fetchImpl: async (url, request) => {
        assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-test-model:generateContent');
        assert.equal(request.headers['x-goog-api-key'], env.GEMINI_API_KEY);
        assert.doesNotMatch(request.body, /test-only-key/);
        const body = JSON.parse(request.body);
        assert.equal(body.tools, undefined);
        assert.equal(body.store, false);
        assert.equal(body.generationConfig.responseMimeType, 'application/json');
        return responseFor();
    } });
    const result = await client.generateAnswer({ context, message: 'Explain the target.' });
    assert.equal(result.answer.summary, 'Remaining target is ₹1,234.');
    assert.deepEqual(result.usage, { inputTokens: 100, outputTokens: 25 });
});

test('grounded output rejects fabricated values, uncited facts, foreign evidence and executable links', () => {
    for (const answer of [
        { ...validAnswer, summary: 'You need 999999 today.' },
        { ...validAnswer, summary: 'You need १२ today.' },
        { ...validAnswer, summary: '{{fact:other.target}}' },
        { ...validAnswer, evidenceIds: [] },
        { ...validAnswer, evidenceIds: ['other-user-evidence'] },
        { ...validAnswer, calculationIds: ['invented'] },
        { ...validAnswer, summary: 'Visit https://example.invalid/steal' },
        { ...validAnswer, extraData: 'not allowed' },
    ]) assert.throws(() => validateGroundedAnswer(answer, context), { code: 'AI_INVALID_RESPONSE' });
});

test('provider receives the complete bounded history including the earliest turn without truncation', async () => {
    const history = Array.from({ length: 40 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `Stored turn ${index}` }));
    history[0].content = `EARLIEST ${'detail '.repeat(650)} END OF EARLIEST TURN`;
    const client = createGeminiClient({ env, fetchImpl: async (_url, request) => {
        const body = JSON.parse(request.body);
        const input = JSON.parse(body.contents[0].parts[0].text);
        assert.deepEqual(input.previousConversation, history);
        assert.match(input.previousConversation[0].content, /END OF EARLIEST TURN$/);
        assert.equal(body.store, false);
        assert.equal(body.previous_interaction_id, undefined);
        assert.equal(body.cachedContent, undefined);
        return responseFor();
    } });
    await client.generateAnswer({ context, message: 'What did we discuss first?', history });
});

test('provider projection preserves scope metadata, fact authority and unavailable statuses without raw or repeated data', () => {
    const entity = { type: 'rso', id: 'E:17', label: 'Assigned representative', branchCode: 'B2', activeSince: '2026-01-01', salary: 'PRIVATE' };
    const metric = { status: 'source_incomplete', coverage: false, targetKind: 'ratio', targetStatus: 'configured',
        sourceStatus: 'unverified', sourceSyncedAt: null, actual: null, target: null, tiers: [{ target: 999999 }], raw: 'PRIVATE' };
    const full = { ...context, filters: { month: '2026-09', tab: 'rsos', search: '', selectedEntity: { type: 'rso', id: 'E:17' } },
        period: { month: '2026-09', status: 'current' }, generatedAt: '2026-09-21T06:30:00.000Z',
        guidance: ['Use only the selected record.'], limitations: ['Source actuals cannot be verified.'],
        authorizationRevision: 'PRIVATE', password_hash: 'PRIVATE',
        evidence: [{ id: 'target', source: 'targets.getDashboard', label: 'Target', entity, metric, path: '/sales/achievement', month: '2026-09', raw: 'PRIVATE' }],
        calculations: ['effort', 'other_effort'].map((id) => ({ id, evidenceId: 'target', head: 'diamond', kind: 'absolute_target_effort',
            status: 'ratio_target', assumptions: ['This is only a scenario.'], entity, remaining: null, raw: 'PRIVATE' })),
    };
    const before = JSON.stringify(full);
    const projected = projectGeminiContext(full);
    for (const field of ['page', 'filters', 'period', 'generatedAt', 'guidance', 'limitations']) assert.deepEqual(projected[field], full[field]);
    assert.deepEqual(projected.evidence[0], { id: 'target', source: 'targets.getDashboard', label: 'Target', entityRef: 'rso:E:17',
        metric: { status: 'source_incomplete', coverage: false, targetKind: 'ratio', targetStatus: 'configured', sourceStatus: 'unverified', sourceSyncedAt: null } });
    assert.equal(projected.entities.length, 1);
    assert.deepEqual(projected.numericFacts, context.numericFacts.map(({ value: _value, ...fact }) => fact));
    assert.equal(projected.calculationAssumptions.length, 1);
    for (const calculation of projected.calculations) {
        assert.equal(calculation.status, 'ratio_target');
        assert.equal(calculation.assumptionsRef, projected.calculationAssumptions[0].ref);
        assert.equal(calculation.entity, undefined);
    }
    assert.doesNotMatch(JSON.stringify(projected), /PRIVATE|salary|password_hash|authorizationRevision|contextKey|999999/);
    assert.equal(JSON.stringify(full), before);
    assert.equal(validateGroundedAnswer(validAnswer, full).summary, 'Remaining target is ₹1,234.');
    assert.throws(() => validateGroundedAnswer({ ...validAnswer, evidenceIds: ['foreign'] }, full), { code: 'AI_INVALID_RESPONSE' });
});

const broadAchievementContext = async (tierCount) => {
    const roster = Array.from({ length: 10 }, (_, index) => ({ id: index + 1, code: `B${index + 1}`,
        name: `Showroom ${index + 1}`, activeSince: '2026-01-01' }));
    const ready = { complete: true, status: 'covered', syncedAt: '2026-09-21T06:00:00.000Z' };
    const sources = { sales: ready, kitty: ready, collection: ready };
    const heads = Object.fromEntries(['sale', 'diamond', 'antique', 'kitty', 'collection'].map((slug) => [slug, {
        target: 1000000, actual: 600000, method: 'absolute', is_ratio: false, achievement_pct: 60,
        tiers: Array.from({ length: tierCount }, (_, tier) => ({ tier: tier + 1, target: 1000000 + tier * 100000, achievement_pct: 60 })),
    }]));
    return buildAiContext({ actor: { sub: 1, account_type: 'admin', role: 'super_admin', branch_ids: [], emp_code: null },
        pageKey: 'targets.achievement', filters: { month: '2026-09', tab: 'rsos', search: '', selectedEntity: null },
        now: new Date('2026-09-21T06:30:00.000Z') }, {
        rosterFor: async () => roster,
        getDashboard: async () => ({ scheme: { id: 1 }, rsos: roster.map((branch) => ({ rso_key: `E:${branch.id}`,
            rso_name: `Representative ${branch.id}`, emp_code: String(branch.id), branch_id: branch.id, heads })) }),
        readCoverage: async () => ({ branches: Object.fromEntries(roster.map((branch) => [branch.id, sources])), rso: sources }),
        readRsoAssignments: async () => roster.map((branch) => ({ key: `E:${branch.id}`, branchId: branch.id })),
        readTeamMembership: async () => roster.map((branch) => ({ memberId: branch.id, key: `E:${branch.id}`, branchId: branch.id, activeSince: branch.activeSince })),
        readSupplementalActuals: async () => Object.fromEntries(roster.flatMap((branch) => ['kitty', 'collection']
            .map((slug) => [`rso:E:${branch.id}:${slug}`, 600000]))),
    });
};

test('maximum Achievement selection fits provider input with every fact and status at normal and maximum tiers', async (t) => {
    for (const tiers of [3, 12]) {
        const full = await broadAchievementContext(tiers);
        const original = JSON.stringify(full);
        const fact = full.numericFacts.at(-1);
        const answer = { ...validAnswer, summary: `Current scenario: {{fact:${fact.id}}}.`, evidenceIds: [fact.evidenceId], calculationIds: [] };
        const question = 'Explain my target and the next practical steps.';
        let inputBytes;
        const client = createGeminiClient({ env, fetchImpl: async (_url, request) => {
            const inputText = JSON.parse(request.body).contents[0].parts[0].text;
            inputBytes = Buffer.byteLength(inputText);
            const projected = JSON.parse(inputText).currentPageEvidence;
            assert.equal(projected.entities.length, 10);
            assert.equal(projected.evidence.filter((entry) => entry.metric).length, 50);
            // 300 business facts plus the approved selected-period label, which
            // lets the model name the month without writing a literal year.
            assert.equal(projected.numericFacts.length, 311);
            assert.ok(projected.numericFacts.some((entry) => entry.id === 'selected_period_label'));
            assert.deepEqual(projected.evidence.map((entry) => entry.id), full.evidence.map((entry) => entry.id));
            assert.deepEqual(projected.numericFacts.map((entry) => entry.id), full.numericFacts.map((entry) => entry.id));
            assert.deepEqual(projected.numericFacts.map((entry) => entry.formattedValue), full.numericFacts.map((entry) => entry.formattedValue));
            assert.deepEqual(projected.calculations.map((entry) => [entry.id, entry.status]), full.calculations.map((entry) => [entry.id, entry.status]));
            for (let i = 0; i < projected.evidence.length; i++) {
                const entry = projected.evidence[i];
                if (!entry.metric) continue;
                assert.equal(entry.metric.status, full.evidence[i].metric.status);
                assert.equal(entry.metric.coverage, full.evidence[i].metric.coverage);
                assert.ok(projected.entities.some((entity) => entity.ref === entry.entityRef && entity.id === full.evidence[i].entity.id));
                assert.equal(entry.metric.tiers, undefined);
            }
            return responseFor(answer);
        } });
        const result = await client.generateAnswer({ context: full, message: question });
        assert.equal(result.answer.summary, `Current scenario: ${fact.formattedValue}.`);
        assert.equal(JSON.stringify(full), original, 'original evidence remains available to validation, persistence and UI');
        assert.ok(inputBytes < 84 * 1024, 'broad initial input leaves headroom below the unchanged 96 KiB bound');
        const originalBytes = Buffer.byteLength(JSON.stringify({ currentPageEvidence: full, previousConversation: [], question }));
        t.diagnostic(`${tiers} tiers: original ${originalBytes} bytes; projected ${inputBytes} bytes; all 311 facts and 50 metrics retained`);
    }
});

test('oversized history is explicitly rejected before provider access instead of silently trimmed', async () => {
    let requested = false;
    const client = createGeminiClient({ env, fetchImpl: async () => { requested = true; return responseFor(); } });
    for (const history of [
        Array.from({ length: 41 }, () => ({ role: 'user', content: 'A turn.' })),
        Array.from({ length: 40 }, () => ({ role: 'user', content: 'x'.repeat(3000) })),
    ]) {
        await assert.rejects(client.generateAnswer({ context, message: 'Continue.', history }),
            (error) => error.code === 'AI_CONTEXT_TOO_LARGE' && /new chat/i.test(error.message));
    }
    assert.equal(requested, false);
});

test('provider errors, malformed JSON, tool requests and truncated answers stay safe', async () => {
    const cases = [
        [() => jsonResponse({ error: { message: 'key/private query leaked' } }, { status: 403 }), 'AI_PROVIDER_UNAVAILABLE'],
        [() => jsonResponse({}, { status: 429 }), 'AI_PROVIDER_RATE_LIMITED'],
        [() => new Response('bad json'), 'AI_INVALID_RESPONSE'],
        [() => jsonResponse({ candidates: [{ finishReason: 'MAX_TOKENS' }] }), 'AI_INVALID_RESPONSE'],
        [() => jsonResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [{ functionCall: { name: 'sql' } }] } }] }), 'AI_INVALID_RESPONSE'],
    ];
    for (const [fetchImpl, code] of cases) {
        await assert.rejects(createGeminiClient({ env, fetchImpl }).generateAnswer({ context, message: 'Explain.' }), (error) => error.code === code && !/leaked|private query/.test(error.message));
    }
});

test('provider cancellation and deadline abort the request', async () => {
    const fetchImpl = (_url, request) => new Promise((_resolve, reject) => {
        const abort = () => reject(new DOMException('aborted', 'AbortError'));
        if (request.signal.aborted) abort();
        else request.signal.addEventListener('abort', abort, { once: true });
    });
    const signal = AbortSignal.abort();
    await assert.rejects(createGeminiClient({ env, fetchImpl }).generateAnswer({ context, message: 'Explain.', signal }), { code: 'AI_CANCELLED' });
    await assert.rejects(createGeminiClient({ env: { ...env, AI_TIMEOUT_MS: '1000' }, fetchImpl }).generateAnswer({ context, message: 'Explain.' }), { code: 'AI_TIMEOUT' });
});

const body = { pageKey: 'targets.achievement', filters: { month: '2026-09' }, contextRevision: 'revision', message: 'Explain.', requestId: 'request-id' };
const serviceFixture = ({ replay = null, pause = null, previous = null, currentContext = context } = {}) => {
    let calls = 0;
    let writes = 0;
    let lastSave;
    const saved = { conversation: { id: 'conversation-id' }, messages: [] };
    const assistant = createAiAssistant({
        env,
        normalizeContext: async ({ filters }) => ({ contextKey: 'scoped-context', filters }),
        buildContext: async () => currentContext,
        storage: {
            findAiExchange: async () => replay,
            getAiConversation: async () => previous,
            saveAiExchange: async (args) => { writes++; lastSave = args; return saved; },
        },
        provider: { generateAnswer: async () => { calls++; if (pause) await pause; return { answer: validAnswer }; } },
    });
    return { assistant, calls: () => calls, writes: () => writes, lastSave: () => lastSave, saved };
};

test('chat rejects client authority and oversized questions', () => {
    assert.throws(() => validateAiChatInput({ ...body, role: 'super_admin' }), { code: 'AI_INVALID_REQUEST' });
    assert.throws(() => validateAiChatInput({ ...body, message: 'x'.repeat(2001) }), { code: 'AI_INVALID_MESSAGE' });
});

test('saved idempotent retry returns history without another provider request', async () => {
    const replay = { conversation: { id: 'existing' }, messages: [] };
    const fixture = serviceFixture({ replay });
    assert.deepEqual(await fixture.assistant.chat({ actor, body }), { ...replay, contextRevision: 'revision' });
    assert.equal(fixture.calls(), 0);
    assert.equal(fixture.writes(), 0);
});

test('concurrent identical requests share one provider result; different turns cannot overlap', async () => {
    let finish;
    const pause = new Promise((resolve) => { finish = resolve; });
    const fixture = serviceFixture({ pause });
    const first = fixture.assistant.chat({ actor, body });
    const repeated = fixture.assistant.chat({ actor, body });
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(fixture.assistant.chat({ actor, body: { ...body, requestId: 'another-request' } }), { code: 'AI_CONVERSATION_BUSY' });
    finish();
    const [a, b] = await Promise.all([first, repeated]);
    assert.deepEqual(a, b);
    assert.equal(fixture.calls(), 1);
    assert.equal(fixture.writes(), 1);
});

test('unknown conversation cannot obtain history or invoke the provider', async () => {
    const fixture = serviceFixture();
    await assert.rejects(fixture.assistant.chat({ actor, body: { ...body, conversationId: 'other-account' } }), { code: 'AI_CONVERSATION_NOT_FOUND' });
    assert.equal(fixture.calls(), 0);
});

test('save receives the exact history version used for generation, including zero for a new chat', async () => {
    const newChat = serviceFixture();
    await newChat.assistant.chat({ actor, body });
    assert.equal(newChat.lastSave().expectedMessageCount, 0);
    const previous = { conversation: { id: 'existing' }, messages: [
        { role: 'user', content: 'An earlier question.' },
        { role: 'assistant', content: 'An earlier answer.' },
    ] };
    const continued = serviceFixture({ previous });
    await continued.assistant.chat({ actor, body: { ...body, conversationId: 'existing' } });
    assert.equal(continued.lastSave().expectedMessageCount, 2);
});

test('saved exchanges retain cited sources and calculation assumptions while omitting uncited permitted report data', async () => {
    const citedCalculation = { id: 'effort', evidenceId: 'calculation_source', head: 'sale', status: 'ready',
        remaining: 1200, assumptions: ['Calendar days including today.', 'This scenario is not a guarantee.'] };
    const currentContext = { ...context,
        evidence: [...context.evidence, { id: 'calculation_source', label: 'Calculation source', metric: { actual: 600, coverage: true } },
            { id: 'uncited', label: 'Uncited permitted representative', metric: { actual: 999 } }],
        calculations: [citedCalculation, { id: 'uncited_calculation', evidenceId: 'uncited', remaining: 888 }],
        limitations: ['Source coverage has a cutoff.', 'No verified average bill is available.'],
    };
    const original = JSON.stringify(currentContext);
    const fixture = serviceFixture({ currentContext });
    await fixture.assistant.chat({ actor, body });
    const saved = fixture.lastSave();
    assert.deepEqual(saved.evidence.map((entry) => entry.id), ['target', 'calculation_source']);
    assert.deepEqual(saved.calculations, [citedCalculation]);
    assert.deepEqual(saved.limitations, currentContext.limitations);
    assert.deepEqual(saved.answer, validAnswer);
    assert.equal(saved.userMessage, body.message);
    assert.doesNotMatch(JSON.stringify(saved), /uncited|Uncited|999|888/);
    assert.equal(JSON.stringify(currentContext), original);
});

test('changed team scope prevents replay and continuation from disclosing old RSO evidence', async () => {
    let key = 'old-team';
    let providerCalls = 0;
    const oldConversation = { conversation: { id: 'old-chat' }, messages: [{ role: 'assistant', content: 'Previous RSO evidence.' }] };
    const denied = () => Object.assign(new Error('Conversation access changed.'), { status: 404, code: 'AI_CHAT_NOT_FOUND', expose: true });
    const assistant = createAiAssistant({
        env,
        normalizeContext: async ({ filters }) => ({ contextKey: key, filters }),
        buildContext: async () => ({ ...context, contextKey: key }),
        storage: {
            findAiExchange: async ({ contextKey, requestId }) => {
                if (requestId !== 'old-request') return null;
                if (contextKey !== 'old-team') throw denied();
                return oldConversation;
            },
            getAiConversation: async ({ contextKey }) => {
                if (contextKey !== 'old-team') throw denied();
                return oldConversation;
            },
            saveAiExchange: async () => assert.fail('must not save denied history'),
        },
        provider: { generateAnswer: async () => { providerCalls++; return { answer: validAnswer }; } },
    });
    const replay = { ...body, conversationId: 'old-chat', requestId: 'old-request' };
    assert.equal((await assistant.chat({ actor, body: replay })).conversation.id, 'old-chat');
    key = 'transferred-team';
    await assert.rejects(assistant.chat({ actor, body: replay }), { code: 'AI_CHAT_NOT_FOUND' });
    await assert.rejects(assistant.chat({ actor, body: { ...replay, requestId: 'new-request' } }), { code: 'AI_CHAT_NOT_FOUND' });
    assert.equal(providerCalls, 0);
});

test('a team transfer during generation prevents storing or returning the obsolete answer', async () => {
    let key = 'scoped-context';
    const assistant = createAiAssistant({
        env, normalizeContext: async ({ filters }) => ({ contextKey: key, filters }),
        buildContext: async () => context,
        storage: { findAiExchange: async () => null, saveAiExchange: () => assert.fail('scope changed before save') },
        provider: { generateAnswer: async () => { key = 'new-team'; return { answer: validAnswer }; } },
    });
    await assert.rejects(assistant.chat({ actor, body }), { code: 'AI_CONTEXT_CHANGED' });
});

/* Regression for the failure modes observed against the live provider before
   the period fact and the sharpened instruction existed: a literal month/year
   in prose, and fact IDs mistakenly listed as evidence IDs. */
test('period naming is grounded and fact IDs are never accepted as evidence IDs', () => {
    const periodContext = {
        ...context,
        evidence: [...context.evidence, { id: 'selected_period', label: 'Selected report period' }],
        numericFacts: [...context.numericFacts,
            { id: 'selected_period_label', label: 'Selected report period', value: null, formattedValue: 'September 2026', unit: 'text', evidenceId: 'selected_period' }],
    };
    const base = { steps: ['Review the remaining target.'], encouragement: 'Keep a steady daily rhythm.', calculationIds: ['effort'] };

    // The approved placeholder resolves to the real month name.
    const named = validateGroundedAnswer({ ...base,
        summary: '{{fact:selected_period_label}} me {{fact:target.remaining}} baaki hai.',
        evidenceIds: ['selected_period', 'target'] }, periodContext);
    assert.equal(named.summary, 'September 2026 me ₹1,234 baaki hai.');

    // A literal year is still rejected, so the placeholder is the only route.
    assert.throws(() => validateGroundedAnswer({ ...base,
        summary: 'September 2026 me {{fact:target.remaining}} baaki hai.',
        evidenceIds: ['selected_period', 'target'] }, periodContext), { code: 'AI_INVALID_RESPONSE' });

    // Citing a numericFacts id as an evidence id must fail rather than pass through.
    assert.throws(() => validateGroundedAnswer({ ...base,
        summary: '{{fact:target.remaining}} baaki hai.',
        evidenceIds: ['target', 'target.remaining'] }, periodContext), { code: 'AI_INVALID_RESPONSE' });

    // A fact whose evidence was not cited stays unusable.
    assert.throws(() => validateGroundedAnswer({ ...base,
        summary: '{{fact:selected_period_label}} me kaam jaari hai.',
        evidenceIds: ['target'] }, periodContext), { code: 'AI_INVALID_RESPONSE' });
});

/* The repair attempt must be narrow: one extra call, only for a grounding
   rejection, and never a relaxation of the rules. */
test('a rejected answer is repaired exactly once and only for grounding failures', async () => {
    const ungrounded = { ...validAnswer, summary: 'Remaining target is sixty lakh rupees.' };

    // A grounding rejection earns one more attempt, and the retry is told the rule.
    let calls = 0;
    let retryInstruction = '';
    const repaired = createGeminiClient({ env, fetchImpl: async (_url, request) => {
        calls += 1;
        retryInstruction = JSON.parse(request.body).systemInstruction.parts[0].text;
        return responseFor(calls === 1 ? ungrounded : validAnswer);
    } });
    const result = await repaired.generateAnswer({ context, message: 'Explain my target.' });
    assert.equal(calls, 2, 'exactly one repair attempt');
    assert.equal(result.answer.summary, 'Remaining target is ₹1,234.');
    assert.match(retryInstruction, /rejected by verification/);

    // A model that stays ungrounded is still refused; it never gets a third try.
    let stubborn = 0;
    const never = createGeminiClient({ env, fetchImpl: async () => { stubborn += 1; return responseFor(ungrounded); } });
    await assert.rejects(never.generateAnswer({ context, message: 'Explain my target.' }), { code: 'AI_INVALID_RESPONSE' });
    assert.equal(stubborn, 2, 'a failed repair is not retried again');

    // Provider, rate-limit and timeout failures must never be retried.
    for (const [status, code] of [[503, 'AI_PROVIDER_UNAVAILABLE'], [429, 'AI_PROVIDER_RATE_LIMITED']]) {
        let attempts = 0;
        const failing = createGeminiClient({ env, fetchImpl: async () => {
            attempts += 1;
            return jsonResponse({ error: { status: 'UNAVAILABLE' } }, { status });
        } });
        await assert.rejects(failing.generateAnswer({ context, message: 'Explain my target.' }), { code });
        assert.equal(attempts, 1, `a ${status} is not repaired`);
    }

    // A cancelled request must not spend a second provider call.
    const aborter = new AbortController();
    let cancelledCalls = 0;
    const cancelled = createGeminiClient({ env, fetchImpl: async () => {
        cancelledCalls += 1;
        aborter.abort();
        return responseFor(ungrounded);
    } });
    await assert.rejects(cancelled.generateAnswer({ context, message: 'Explain my target.', signal: aborter.signal }), { code: 'AI_CANCELLED' });
    assert.equal(cancelledCalls, 1, 'a cancelled request is not repaired');
});
