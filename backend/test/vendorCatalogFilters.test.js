/* Catalog weight / carat range filters.
 *
 * Gold-plain and PJWS are browsed by net weight in grams, diamond by carat.
 * The filter builder is shared with the bulk-approval selection, so the two
 * things worth pinning are that an absent bound adds no SQL at all (an empty
 * input must not become "> 0") and that supplied bounds are parameterised
 * rather than interpolated.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildStaffProductFilter } from '../src/services/vendorProduct.service.js';

const base = { statuses: ['approved'] };

test('no range given adds no weight or carat predicate', () => {
    const { whereSql, params } = buildStaffProductFilter(base);
    assert.doesNotMatch(whereSql, /net_weight/);
    assert.doesNotMatch(whereSql, /diamond_carat/);
    assert.equal(params.length, 1, 'only the status array');
});

test('blank strings are treated as "no bound", not as zero', () => {
    const { whereSql } = buildStaffProductFilter({
        ...base, netWeightMin: '', netWeightMax: null, caratMin: undefined, caratMax: '',
    });
    assert.doesNotMatch(whereSql, /net_weight/);
    assert.doesNotMatch(whereSql, /diamond_carat/);
});

test('a net weight range becomes two parameterised bounds', () => {
    const { whereSql, params } = buildStaffProductFilter({
        ...base, netWeightMin: '5', netWeightMax: '18.5',
    });
    assert.match(whereSql, /p\.net_weight >= \$\d+/);
    assert.match(whereSql, /p\.net_weight <= \$\d+/);
    assert.ok(params.includes(5));
    assert.ok(params.includes(18.5));
    /* Values must travel as parameters — never spliced into the SQL. */
    assert.doesNotMatch(whereSql, /18\.5/);
});

test('only one side of the range is honoured when only one is given', () => {
    const min = buildStaffProductFilter({ ...base, netWeightMin: '10' });
    assert.match(min.whereSql, /p\.net_weight >= \$\d+/);
    assert.doesNotMatch(min.whereSql, /p\.net_weight <= /);

    const max = buildStaffProductFilter({ ...base, netWeightMax: '10' });
    assert.match(max.whereSql, /p\.net_weight <= \$\d+/);
    assert.doesNotMatch(max.whereSql, /p\.net_weight >= /);
});

test('carat bounds target diamond_carat, not net weight', () => {
    const { whereSql, params } = buildStaffProductFilter({
        ...base, caratMin: '0.5', caratMax: '2',
    });
    assert.match(whereSql, /p\.diamond_carat >= \$\d+/);
    assert.match(whereSql, /p\.diamond_carat <= \$\d+/);
    assert.doesNotMatch(whereSql, /net_weight/);
    assert.ok(params.includes(0.5));
    assert.ok(params.includes(2));
});

test('a zero lower bound is a real bound and survives', () => {
    const { whereSql, params } = buildStaffProductFilter({ ...base, netWeightMin: '0' });
    assert.match(whereSql, /p\.net_weight >= \$\d+/);
    assert.ok(params.includes(0));
});

test('junk and negative bounds are dropped rather than passed to SQL', () => {
    for (const bad of ['abc', '-5', NaN, {}, [], '1e999']) {
        const { whereSql } = buildStaffProductFilter({ ...base, netWeightMin: bad, caratMax: bad });
        assert.doesNotMatch(whereSql, /net_weight/, `"${String(bad)}" must not become a bound`);
        assert.doesNotMatch(whereSql, /diamond_carat/, `"${String(bad)}" must not become a bound`);
    }
});

test('ranges compose with the existing search, vendor and category filters', () => {
    const { whereSql, params } = buildStaffProductFilter({
        q: 'ring',
        vendorIds: [3],
        statuses: ['approved'],
        masterCategories: ['gold-plain'],
        netWeightMin: '2',
        netWeightMax: '4',
    });

    assert.match(whereSql, /ILIKE/);
    assert.match(whereSql, /p\.vendor_id = ANY/);
    assert.match(whereSql, /p\.master_category = ANY/);
    assert.match(whereSql, /p\.net_weight >= /);
    assert.match(whereSql, /p\.net_weight <= /);

    /* Every $n in the clause must have a matching entry in params — an
       off-by-one here is a runtime "bind message supplies N parameters". */
    const highest = Math.max(...[...whereSql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    assert.equal(highest, params.length, 'placeholder count must match params length');
});

test('norm product names match exactly after case and whitespace normalization', () => {
    const { whereSql, params } = buildStaffProductFilter({
        ...base, productName: '  Finger Ring Ladies  ', masterCategories: ['gold-plain'],
    });
    assert.match(whereSql, /UPPER\(TRIM\(p\.name\)\) = \$\d+/);
    assert.doesNotMatch(whereSql, /ILIKE|vendor_tag_id|vendor_name/);
    assert.ok(params.includes('FINGER RING LADIES'));
    assert.doesNotMatch(whereSql, /FINGER RING LADIES/);
});

test('norm exact names cannot broaden into SQL wildcards or malformed array queries', () => {
    const { params } = buildStaffProductFilter({ ...base, productName: "RING_%' OR TRUE --" });
    assert.ok(params.includes("RING_%' OR TRUE --"));
    for (const productName of [[], ['RING'], {}, null]) {
        assert.throws(() => buildStaffProductFilter({ ...base, productName }), (err) => err.status === 400);
    }
});

test('adjacent norm slabs use an exclusive max; top and point slabs keep inclusive max', () => {
    for (const rangeMaxExclusive of [true, 'true']) {
        const { whereSql, params } = buildStaffProductFilter({
            ...base, productName: 'RING', netWeightMin: 5, netWeightMax: 10, rangeMaxExclusive,
        });
        assert.match(whereSql, /p\.net_weight >= \$\d+/);
        assert.match(whereSql, /p\.net_weight < \$\d+/);
        assert.doesNotMatch(whereSql, /p\.net_weight <= /);
        assert.ok(params.includes(5));
        assert.ok(params.includes(10));
    }
    for (const rangeMaxExclusive of [false, 'false', undefined]) {
        const { whereSql } = buildStaffProductFilter({
            ...base, netWeightMin: 10, netWeightMax: 10, rangeMaxExclusive,
        });
        assert.match(whereSql, /p\.net_weight >= \$\d+/);
        assert.match(whereSql, /p\.net_weight <= \$\d+/);
    }
});

test('diamond norm slab uses carat bounds without filtering gross or net grams', () => {
    const { whereSql } = buildStaffProductFilter({
        ...base, productName: 'RING', masterCategories: ['diamond-jewellery'],
        caratMin: 0.5, caratMax: 1, rangeMaxExclusive: true,
    });
    assert.match(whereSql, /p\.diamond_carat >= \$\d+/);
    assert.match(whereSql, /p\.diamond_carat < \$\d+/);
    assert.doesNotMatch(whereSql, /net_weight|gross_weight/);
});
