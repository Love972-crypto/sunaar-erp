import test from 'node:test';
import assert from 'node:assert/strict';
import {
    slabContains, slabContainsSql, slabIsTopSql, resolveSlab, slabConflicts, conflictingSlabIds,
    slabGaps, slabsOverlap, isZeroWidthSlab, topSlabWeight,
} from '../src/services/normSlab.rules.js';

const slab = (id, min_weight, max_weight) => ({ id, product_id: 6, min_weight, max_weight });

test('boundary table: half-open slabs, the top slab owns its maximum', () => {
    const lower = { min: 0, max: 5, isTop: false }, upper = { min: 5, max: 10, isTop: true };
    for (const [value, inLower, inUpper] of [
        [0, true, false], [4.999, true, false], [5, false, true], ['5.000', false, true],
        [9.999, false, true], [10, false, true], [10.001, false, false], [-0.001, false, false],
    ]) {
        assert.equal(slabContains(lower, value), inLower, `${value} in [0,5)`);
        assert.equal(slabContains(upper, value), inUpper, `${value} in [5,10]`);
    }
    assert.equal(slabContains({ min: 5, max: 10, isTop: false }, 10), false, 'a non-top slab never owns its maximum');
    for (const value of [null, '', true, 'abc', Number.NaN]) assert.equal(slabContains(upper, value), false);
    assert.equal(slabContains({ min: 10, max: 5, isTop: true }, 7), false, 'inverted bounds own nothing');
});

test('5.000 resolves into [5,10) and never into both neighbours', () => {
    const slabs = [slab(1, '0.000', '5.000'), slab(2, '5.000', '10.000'), slab(3, '10.000', '20.000')];
    assert.deepEqual(resolveSlab(slabs, 5), { slab: slabs[1], slab_id: 2 });
    assert.equal(resolveSlab(slabs, '10.000').slab_id, 3);
    assert.equal(resolveSlab(slabs, 20).slab_id, 3, 'top slab owns the product maximum');
    assert.deepEqual(resolveSlab(slabs, 20.5), { code: 'NO_SLAB_MATCH', slab_ids: [] });
    assert.deepEqual(resolveSlab(slabs, null), { code: 'MEASUREMENT_UNAVAILABLE', slab_ids: [] });
    assert.equal(topSlabWeight(slabs), 20);
});

test('overlapping and tie-top slabs are ambiguous and reported as conflicts', () => {
    const overlapping = [slab(1, 0, 5), slab(2, 5, 10), slab(3, 4, 6)];
    assert.deepEqual(resolveSlab(overlapping, 5), { code: 'SLAB_AMBIGUOUS', slab_ids: [2, 3] });
    assert.deepEqual(slabConflicts(overlapping), [
        { type: 'overlap', slab_ids: [1, 3] }, { type: 'overlap', slab_ids: [2, 3] },
    ]);

    const tie = [slab(1, 0, 10), slab(2, 5, 10)];
    assert.deepEqual(slabConflicts(tie).map((conflict) => conflict.type), ['tie_top', 'overlap']);
    assert.deepEqual(resolveSlab(tie, 10), { code: 'SLAB_AMBIGUOUS', slab_ids: [1, 2] });

    // A tie for top is rejected even when the two slabs share only the boundary.
    const boundaryTie = [slab(1, 0, 10), slab(2, 10, 10)];
    assert.deepEqual(slabConflicts(boundaryTie).find((conflict) => conflict.type === 'tie_top').slab_ids, [1, 2]);

    assert.deepEqual(slabConflicts([slab(1, 0, 5), slab(2, 5, 10)]), [], 'adjacent half-open slabs do not conflict');
    assert.deepEqual(conflictingSlabIds({ min_weight: 4, max_weight: 6 }, [slab(1, 0, 5), slab(2, 5, 10)]), [1, 2]);
    assert.deepEqual(conflictingSlabIds({ id: 2, min_weight: 5, max_weight: 12 }, [slab(1, 0, 5), slab(2, 5, 10)]), [], 'an update is not compared with itself');
    assert.deepEqual(conflictingSlabIds({ min_weight: 10, max_weight: 10 }, [slab(1, 0, 5), slab(2, 5, 10)]), [2], 'a new slab sharing the top max ties');
});

test('zero-width slabs keep one identical exact-weight rule', () => {
    assert.equal(isZeroWidthSlab(slab(1, '5.000', '5.000')), true);
    assert.equal(slabContains({ min: 5, max: 5, isTop: false }, 5), true);
    assert.equal(slabContains({ min: 5, max: 5, isTop: false }, 5.001), false);
    const slabs = [slab(1, 5, 5), slab(2, 5, 10)];
    assert.deepEqual(resolveSlab(slabs, 5), { code: 'SLAB_AMBIGUOUS', slab_ids: [1, 2] }, 'no precedence is guessed');
    assert.equal(resolveSlab(slabs, 6).slab_id, 2);
    assert.equal(slabsOverlap({ min: 5, max: 5, isTop: false }, { min: 0, max: 5, isTop: false }), false);
});

test('gaps between slabs are reported as half-open ranges', () => {
    assert.deepEqual(slabGaps([slab(2, 6, 10), slab(1, 0, 5), slab(3, 12, 20)]), [{ from: 5, to: 6 }, { from: 10, to: 12 }]);
    assert.deepEqual(slabGaps([slab(1, 0, 5), slab(2, 5, 10)]), []);
    assert.deepEqual(slabGaps([slab(1, 0, 10), slab(2, 2, 4), slab(3, 10, 12)]), []);
});

test('SQL rule is the same predicate as slabContains', () => {
    assert.equal(slabContainsSql('m', 's', 's.is_top'),
        '(m >= s.min_weight AND (m < s.max_weight OR (m = s.max_weight AND ((s.is_top) OR s.min_weight = s.max_weight))))');
    assert.equal(slabContainsSql('x', { min: '$4::numeric', max: '$5::numeric' }, '$6::boolean'),
        '(x >= $4::numeric AND (x < $5::numeric OR (x = $5::numeric AND (($6::boolean) OR $4::numeric = $5::numeric))))');
    assert.match(slabIsTopSql('n'), /^\(n\.max_weight = \(SELECT MAX\(top_slab\.max_weight\) FROM inventory\.stock_norm_slabs top_slab WHERE top_slab\.product_id = n\.product_id\)\)$/);
    assert.throws(() => slabContainsSql('x', 's; DROP TABLE x'), /Invalid slab alias/);
    assert.throws(() => slabIsTopSql('n', 'stock_norm_slabs; --'), /Invalid slab table/);

    // Evaluate the SQL text with JavaScript semantics to prove both forms agree.
    const evaluate = (value, min, max, isTop) => {
        const sql = slabContainsSql('v', { min: 'lo', max: 'hi' }, 'top')
            .replaceAll('AND', '&&').replaceAll('OR', '||').replaceAll(' = ', ' === ');
        return Function('v', 'lo', 'hi', 'top', `return ${sql};`)(value, min, max, isTop);
    };
    for (const [min, max] of [[0, 5], [5, 10], [5, 5]]) {
        for (const isTop of [false, true]) {
            for (const value of [-1, 0, 4.999, 5, 7, 9.999, 10, 11]) {
                assert.equal(evaluate(value, min, max, isTop), slabContains({ min, max, isTop }, value), `${value} in ${min}-${max} top=${isTop}`);
            }
        }
    }
});
