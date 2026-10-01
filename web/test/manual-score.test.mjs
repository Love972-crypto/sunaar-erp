/* Manual scoring numbers (owner, 1-Oct-2026): the page checks the number
 * before sending it, by the rule the server applies - a parameter's score,
 * from 0 up to its weightage.
 *   node --test web/test/manual-score.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { manualScoreProblem } from '../src/pages/targets/targetEditorModel.js';

test('a manual number can be saved from 0 up to the weightage', () => {
    for (const value of ['0', '7', '3.5', 7, 0]) assert.equal(manualScoreProblem(value, 7), null, `value ${value}`);
    assert.equal(manualScoreProblem('12.5', '12.50000000'), null, 'the weightage as the API stores it');
});

test('a blank, a non-figure, a negative or anything above the weightage is named', () => {
    assert.equal(manualScoreProblem('', 7), 'Enter the number.');
    assert.equal(manualScoreProblem('   ', 7), 'Enter the number.');
    assert.equal(manualScoreProblem('abc', 7), 'Enter the number as a figure.');
    assert.equal(manualScoreProblem('-1', 7), 'Use a number from 0 to the weightage, 7.');
    assert.equal(manualScoreProblem('70', 7), 'Use a number from 0 to the weightage, 7.');
    assert.equal(manualScoreProblem('0.5', 0), 'Use a number from 0 to the weightage, 0.', 'a parameter weighted 0 takes only 0');
});
