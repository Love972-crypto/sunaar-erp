/* Showroom sale scope (owner decision, Nov 2026): from Nov 2026 the showroom
 * Sale counts Gold Plain + Diamond + Antique / PJWS and only the Others
 * master categories the month's scheme includes. Pure rule tests, no DB. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    SALE_SCOPE_MAX_NAME, SALE_SCOPE_MAX_OTHERS, normalizeSaleOthers, parseSaleOthersInput,
    saleCategoryKeySql, saleLineMasterSql, saleScopeApplies, saleScopeFilterSql, showroomSaleScope,
} from '../src/services/showroomSaleScope.rules.js';

test('Oct 2026 and earlier keep the all-lines sale; Nov 2026 onward is scoped', () => {
    assert.equal(saleScopeApplies('2026-10'), false);
    assert.equal(saleScopeApplies('2026-10-01'), false);
    assert.equal(saleScopeApplies('2025-12'), false);
    assert.equal(saleScopeApplies('2026-11'), true);
    assert.equal(saleScopeApplies('2026-11-01'), true);
    assert.equal(saleScopeApplies('2027-01'), true);
    assert.equal(saleScopeApplies(null), false);
    assert.equal(showroomSaleScope('2026-10-01', { sale_included_others: ['SILVER'] }), null);
});

test('no Others count by default', () => {
    assert.deepEqual(showroomSaleScope('2026-11-01', null), { others: [] });
    assert.deepEqual(showroomSaleScope('2026-11-01', { sale_included_others: null }), { others: [] });
    assert.deepEqual(showroomSaleScope('2026-12-01', { sale_included_others: [' silver ', 'COIN'] }), { others: ['COIN', 'SILVER'] });
});

test('Others names are trimmed, upper-cased, de-duplicated and sorted', () => {
    assert.deepEqual(normalizeSaleOthers([' silver', 'Silver ', '', '  ', 'coin', 42]), ['COIN', 'SILVER']);
    assert.deepEqual(normalizeSaleOthers('SILVER'), []);
});

test('the SQL filter binds the Others list at the given parameter', () => {
    const sql = saleScopeFilterSql(4);
    assert.match(sql, /_main_category IN \('gold-plain', 'diamond-jewellery', 'pjws'\)/);
    assert.match(sql, /COALESCE\(_main_category, 'others'\) = 'others'/);
    assert.match(sql, /= ANY\(\$4::text\[\]\)/);
    assert.throws(() => saleScopeFilterSql(0));
    assert.throws(() => saleScopeFilterSql('x'));
});

test('an Others-tagged line is read through the Categories master', () => {
    const sql = saleScopeFilterSql(2);
    // master Diamond / Gold / Antique names count; master Others only when listed
    assert.match(sql, /FROM core\.categories c/);
    assert.match(sql, /c\.main_category IN \('gold-plain', 'diamond-jewellery', 'pjws'\) OR \(c\.main_category = 'others'/);
    // the SP master category wins, then category, then product category
    assert.match(sql, /WHEN UPPER\(BTRIM\(mastercat, E' \\t\\r\\n'\)\) THEN 1 WHEN UPPER\(BTRIM\(cat, E' \\t\\r\\n'\)\) THEN 2/);
    // a line the master does not know never counts
    assert.match(sql, /LIMIT 1\), FALSE\)/);
    assert.equal(saleCategoryKeySql('x'), "UPPER(BTRIM(x, E' \\t\\r\\n'))");
    assert.match(saleLineMasterSql('c.id', 't'), /IN \(UPPER\(BTRIM\(t\.mastercat/);
});

test('admin input is validated before it is saved', () => {
    assert.deepEqual(parseSaleOthersInput([' silver ', 'SILVER']), ['SILVER']);
    assert.deepEqual(parseSaleOthersInput([]), []);
    for (const bad of [null, 'SILVER', [1], ['x'.repeat(SALE_SCOPE_MAX_NAME + 1)],
        Array.from({ length: SALE_SCOPE_MAX_OTHERS + 1 }, (_, i) => `C${i}`)]) {
        assert.throws(() => parseSaleOthersInput(bad), (err) => err.status === 400 && err.code === 'INVALID_SALE_OTHERS');
    }
});
