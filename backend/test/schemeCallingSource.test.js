import test from 'node:test';
import assert from 'node:assert/strict';

import {
    calculatePendingInstallments,
    normalizeSchemeRow,
    normalizeSchemeRows,
    parseSchemeDate,
    reconciliationScopeFor,
    refreshCurrentTasks,
} from '../src/services/schemeCallingSource.service.js';

const sourceRow = (overrides = {}) => ({
    Branch_ID: 2,
    Branch_Name: ' CHK ',
    Customer_Name: 'Asha',
    Mobile_Number: '9876543210',
    SchemeGroupId: 'G-10',
    SCHEMEACNO: 'A-20',
    Scheme_Type: 'YGS 8',
    Scheme_Amount: '10,000',
    Enrollment_Date: '01-Jan-2026',
    Maturity_Date: '01-Sep-2026',
    Acc_CloseDate: '',
    Maturity_Type: 'OPEN',
    RSO_ID: 52,
    RSO_Name: 'POONAM-158',
    Customer_ID: 'C-1',
    Installment_Amount: 1000,
    Total_Installments: 8,
    Paid_Installments: 1,
    Maturity_Amount: 1000,
    DRAWNO: 2,
    DRAWDATE: '15-Feb-2026',
    Drawstatus: 'Open',
    GroupStatus: 'Active',
    LastpaymentDate: '02-Feb-2026',
    ...overrides,
});

test('pending-installment rule caps expected draw at total, clamps negative, and preserves unknown', () => {
    assert.equal(calculatePendingInstallments({
        drawNo: 2, totalInstallments: 8, paidInstallments: 1,
    }), 1);
    assert.equal(calculatePendingInstallments({
        drawNo: 12, totalInstallments: 8, paidInstallments: 3,
    }), 5);
    assert.equal(calculatePendingInstallments({
        drawNo: 2, totalInstallments: 8, paidInstallments: 5,
    }), 0);
    assert.equal(calculatePendingInstallments({
        drawNo: null, totalInstallments: 8, paidInstallments: 1,
    }), null);
    assert.equal(calculatePendingInstallments({
        drawNo: 2, totalInstallments: null, paidInstallments: 1,
    }), null);
    assert.equal(calculatePendingInstallments({
        drawNo: 2, totalInstallments: 8, paidInstallments: null,
    }), null);
});

test('source row normalization uses branch code, lifecycle identity, scheme-origin RSO and Active+OPEN rule', () => {
    const row = normalizeSchemeRow(sourceRow());
    assert.equal(row.branch_code, 'CHK');
    assert.equal(row.customer_id, 'C-1');
    assert.equal(row.rso_name, 'POONAM');
    assert.equal(row.rso_emp_code, 158);
    assert.equal(row.pending_installments, 1);
    assert.equal(row.is_actionable, true);
    assert.equal(row.enrollment_date, '2026-01-01');
    assert.equal(row.draw_date, '2026-02-15');
    assert.match(row.source_record_key, /^[a-f0-9]{64}$/);

    assert.equal(normalizeSchemeRow(sourceRow({ GroupStatus: 'NotActive' })).is_actionable, false);
    assert.equal(normalizeSchemeRow(sourceRow({ Maturity_Type: 'LOYALTY DRAW' })).is_actionable, false);
    assert.equal(normalizeSchemeRow(sourceRow({ Acc_CloseDate: '03-Mar-2026' })).is_actionable, false);
});

test('de-dup prefers Active+OPEN projection but retains reused account lifecycles', () => {
    const current = sourceRow();
    const duplicateInactive = sourceRow({ GroupStatus: 'NotActive', Paid_Installments: 0 });
    const olderLifecycle = sourceRow({
        Scheme_Type: 'YGS 12',
        Enrollment_Date: '27-Mar-2024',
        Acc_CloseDate: '18-Sep-2024',
        Maturity_Type: 'LOYALTY DRAW',
        GroupStatus: 'Active',
    });
    const result = normalizeSchemeRows([duplicateInactive, current, olderLifecycle]);
    assert.equal(result.rows.length, 2);
    assert.equal(result.duplicates, 1);
    assert.equal(result.actionable, 1);
    assert.ok(result.rows.some((row) => row.is_actionable && row.paid_installments === 1));
    assert.ok(result.rows.some((row) => row.scheme_type === 'YGS 12'));
});

test('partial snapshot reconciliation scope never retires an absent roster branch', () => {
    const scope = reconciliationScopeFor([
        { branch_code: 'CHK', _branch_id: 2 },
        { branch_code: 'CHK', _branch_id: 2 },
        { branch_code: 'MMK', _branch_id: 3 },
        { branch_code: 'UNRESOLVED', _branch_id: null },
    ]);
    assert.deepEqual(scope.branchCodes, ['CHK', 'MMK', 'UNRESOLVED']);
    assert.deepEqual(scope.branchIds, [2, 3]);
    assert.equal(scope.branchCodes.includes('KHO'), false);
    assert.equal(scope.branchIds.includes(8), false);
});

test('monthly task refresh excludes registered/not-open roster branches', async () => {
    const calls = [];
    const client = {
        query: async (sql, params = []) => {
            calls.push({ sql, params });
            return { rowCount: 0, rows: [] };
        },
    };
    await refreshCurrentTasks(client, '2026-08-01', [], '2026-08-23');
    const insert = calls.find(({ sql }) => /INSERT INTO crm\.scheme_call_tasks/i.test(sql));
    const retirePreOpen = calls.find(({ sql }) => /UPDATE crm\.scheme_call_tasks t[\s\S]*FROM core\.v_active_branches/i.test(sql));
    assert.ok(insert);
    assert.match(insert.sql, /JOIN core\.v_active_branches roster ON roster\.id=a\._branch_id/i);
    assert.match(insert.sql, /roster\.active_since IS NOT NULL/i);
    assert.match(insert.sql, /roster\.active_since <= \$2::date/i);
    assert.deepEqual(insert.params, ['2026-08-01', '2026-08-23']);
    assert.ok(retirePreOpen);
    assert.match(retirePreOpen.sql, /roster\.active_since IS NULL OR roster\.active_since > \$2::date/i);
});

test('date parser accepts JewelDB shapes and normalizes its sentinel', () => {
    assert.equal(parseSchemeDate('21/May/2026'), '2026-05-21');
    assert.equal(parseSchemeDate('21-05-2026'), '2026-05-21');
    assert.equal(parseSchemeDate('2026-05-21T00:00:00.000Z'), '2026-05-21');
    assert.equal(parseSchemeDate('01-Jan-1900'), null);
    assert.equal(parseSchemeDate('31-Feb-2026'), null);
    assert.equal(parseSchemeDate('not-a-date'), null);
});
