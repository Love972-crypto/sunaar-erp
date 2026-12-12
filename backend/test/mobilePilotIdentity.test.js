import test from 'node:test';
import assert from 'node:assert/strict';
import { checkIdentities } from '../scripts/check-mobile-pilot.mjs';

const erp = { id: 71, emp_code: '001', role: 'user', code_count: 1 };
const crm = { id: 'account-a', emp_code: '001', branch_id: 'a', is_active: true,
    is_email_verified: true, partner_type: 'employee', role: 'user' };

test('matches only the exact employee code and expected showroom, preserving significant zeros', () => {
    const results = checkIdentities([erp], [{ ...crm, id: 'different', emp_code: '1' }, crm], 'a');
    assert.deepEqual(results, [{ erp_id: 71, emp_code: '001', erp_role: 'user', crm_id: 'account-a', status: 'matched' }]);
});

test('ambiguous, absent, unverified and differently scoped accounts cannot yield an identity link', () => {
    const cases = [
        [{ ...erp, emp_code: ' ' }, [crm], 'missing_erp_code'],
        [{ ...erp, code_count: 2 }, [crm], 'ambiguous_erp_code'],
        [erp, [{ ...crm, emp_code: '1' }], 'missing_crm_code'],
        [erp, [crm, { ...crm, id: 'second' }], 'ambiguous_crm_code'],
        [erp, [{ ...crm, branch_id: 'b' }], 'different_crm_showroom'],
        [erp, [{ ...crm, is_active: false }], 'inactive_crm_account'],
        [erp, [{ ...crm, is_email_verified: false }], 'unverified_crm_account'],
        [erp, [{ ...crm, partner_type: 'partner' }], 'review_crm_account_type'],
        [erp, [{ ...crm, role: 'super_admin' }], 'review_crm_account_type'],
    ];
    for (const [employee, candidates, expected] of cases) {
        const [result] = checkIdentities([employee], candidates, 'a');
        assert.equal(result.status, expected);
        assert.equal(result.crm_id, null);
    }
});
