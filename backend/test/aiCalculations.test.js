import test from 'node:test';
import assert from 'node:assert/strict';
import { aiFiniteNumber, aiMonthPeriod, calculateTargetEffort, formatAiFact } from '../src/utils/aiCalculations.js';

const NOW = new Date('2026-09-21T06:30:00Z');
const scenario = (overrides = {}) => calculateTargetEffort({
    month: '2026-09', target: 1_000_000, actual: 600_000,
    coverageComplete: true, now: NOW, ...overrides,
});

test('absolute target effort uses calendar days including today and verified inputs', () => {
    const result = scenario();
    assert.equal(result.remaining, 400_000);
    assert.equal(result.remainingDays, 10);
    assert.equal(result.dailySales, 40_000);
    assert.equal(result.dailyBills, null);
    assert.equal(result.status, 'ready');
    assert.equal(scenario({ averageBill: 20_000, averageBillVerified: true }).dailyBills, 2);
    assert.equal(scenario({ averageBill: 20_000 }).dailyBills, null);
    for (const averageBill of [0, -5, null, '', Infinity]) {
        assert.equal(scenario({ averageBill, averageBillVerified: true }).dailyBills, null);
    }
});

test('missing source evidence, unknown actuals and unset targets cannot become zero', () => {
    for (const actual of [null, undefined, '', ' ', NaN, Infinity, {}, false]) {
        const result = scenario({ actual });
        assert.equal(result.status, 'incomplete_evidence');
        assert.equal(result.actual, null);
        assert.equal(result.remaining, null);
        assert.equal(result.dailySales, null);
    }
    assert.equal(scenario({ coverageComplete: false, actual: 0 }).actual, null);
    assert.equal(scenario({ target: null }).status, 'no_target');
    assert.equal(scenario({ target: 0 }).dailySales, null);
    assert.equal(scenario({ target: -1 }).status, 'no_target');
    assert.equal(scenario({ actual: 0 }).remaining, 1_000_000);
});

test('signed net returns increase shortfall without flipping their sign', () => {
    const result = scenario({ target: 100, actual: -50 });
    assert.equal(result.remaining, 150);
    assert.equal(result.dailySales, 15);
});

test('ratio targets are not passed through the absolute-target planner', () => {
    const result = scenario({ targetKind: 'ratio' });
    assert.equal(result.status, 'ratio_target');
    assert.equal(result.target, null);
    assert.equal(result.remaining, null);
    assert.equal(result.dailySales, null);
});

test('closed, future and already achieved months have distinct outcomes', () => {
    assert.equal(scenario({ month: '2026-08' }).status, 'period_closed');
    assert.equal(scenario({ month: '2026-08' }).remainingDays, 0);
    assert.equal(scenario({ month: '2026-08' }).dailySales, null);
    assert.equal(scenario({ month: '2026-10', actual: 0 }).status, 'future_period');
    assert.equal(scenario({ month: '2026-10', actual: 0 }).actual, null);
    assert.equal(scenario({ actual: 1_100_000 }).status, 'achieved');
    assert.equal(scenario({ actual: 1_100_000 }).remaining, 0);
    assert.equal(scenario({ actual: 1_100_000 }).dailySales, 0);
});

test('IST midnight and leap-month boundaries determine remaining days', () => {
    const midnight = new Date('2028-02-28T18:30:00Z');
    const period = aiMonthPeriod('2028-02', midnight);
    assert.equal(period.today, '2028-02-29');
    assert.equal(period.to, '2028-02-29');
    const result = scenario({ month: '2028-02', now: midnight });
    assert.equal(result.remainingDays, 1);
    assert.equal(result.dailySales, 400_000);
    assert.equal(aiMonthPeriod('2026-09', new Date('2026-09-30T18:30:00Z')).status, 'closed');
});

test('required money rounds up, and invalid or unsafe inputs are rejected or withheld', () => {
    const result = scenario({ target: 100, actual: 0, now: new Date('2026-09-28T05:00:00Z') });
    assert.equal(result.dailySales, 33.34);
    assert.equal(aiFiniteNumber(Number.MAX_SAFE_INTEGER), null);
    for (const month of ['2026-13', '2026-00', '26-09', '2026-09-01', '2026-9', undefined]) {
        assert.throws(() => scenario({ month }), { code: 'AI_CONTEXT_INVALID' });
    }
    assert.throws(() => scenario({ now: new Date('invalid') }), { code: 'AI_CONTEXT_INVALID' });
    assert.match(formatAiFact(400_000, 'INR'), /4,00,000/);
    assert.equal(formatAiFact(60, '%'), '60%');
    assert.throws(() => formatAiFact(null), { code: 'AI_CONTEXT_INVALID' });
});
