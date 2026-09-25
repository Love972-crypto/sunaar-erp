/* Advance order Send form restores (owner decision 25-Sep-2026, "sab wapas
   lao, naye design me"):
     AO-01  the photo picker reads the picked files again (a native file
            input; the anvatrix TextField passed no event, so nothing was
            ever added and an order with no server photo could not be sent)
     AO-02  "Add Gold Carat" / Diamond Color / Clarity / Gold Color is back
   The rendered twin is web/test/advance-orders.browser.mjs (send form). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    MAX_ADVANCE_ORDER_SPEC_VALUE_LENGTH,
    findSpecOption,
    mergeAdvanceOrderPhotoPick,
    normalizeNewSpecOptionValue,
    validateAdvanceOrderSend,
} from '../src/pages/orders/components/AdvanceOrderSendForm.rules.js';

const WEB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const form = fs.readFileSync(path.join(WEB, 'src/pages/orders/components/AdvanceOrderSendForm.jsx'), 'utf8');

const photo = (name, { type = 'image/jpeg', size = 1000, lastModified = 1 } = {}) => new File(['x'.repeat(size)], name, { type, lastModified });

test('AO-01: picked images are kept, and a no-server-photo order can then pass validation', () => {
    const picked = mergeAdvanceOrderPhotoPick({ current: [], incoming: [photo('front.jpg'), photo('side.png', { type: 'image/png' })], availableSlots: 5 });
    assert.deepEqual(picked.files.map((file) => file.name), ['front.jpg', 'side.png']);
    assert.equal(picked.error, '');
    const values = { vendorId: '7', productName: 'Ring', category: 'gold_plain', netWeightMin: '1', netWeightMax: '2', remark: 'Match it' };
    assert.equal(validateAdvanceOrderSend(values, { uploadCount: 0 }).photos, 'Add a photo because no server reference photo is available');
    assert.equal(validateAdvanceOrderSend(values, { uploadCount: picked.files.length }).photos, undefined, 'the picked photos satisfy the photo rule');
});

test('AO-01: a FileList-like input, duplicates, non-images and the slot limit', () => {
    const front = photo('front.jpg');
    const again = mergeAdvanceOrderPhotoPick({ current: [front], incoming: { 0: front, length: 1 }, availableSlots: 5 });
    assert.deepEqual(again.files, [front], 'the same file picked twice is kept once');
    assert.equal(again.error, '');

    const mixed = mergeAdvanceOrderPhotoPick({ current: [], incoming: [photo('a.jpg'), photo('notes.pdf', { type: 'application/pdf' })], availableSlots: 5 });
    assert.deepEqual(mixed.files.map((file) => file.name), ['a.jpg']);
    assert.equal(mixed.error, 'Only image files can be added');

    const over = mergeAdvanceOrderPhotoPick({ current: [photo('a.jpg')], incoming: [photo('b.jpg', { lastModified: 2 }), photo('c.jpg', { lastModified: 3 })], availableSlots: 2 });
    assert.deepEqual(over.files.map((file) => file.name), ['a.jpg', 'b.jpg'], 'never past the free upload slots');
    assert.equal(over.error, 'Only 1 additional photo was added; the saved-photo limit is now reached');

    const overMany = mergeAdvanceOrderPhotoPick({ current: [], incoming: [1, 2, 3, 4].map((n) => photo(`${n}.jpg`, { lastModified: n })), availableSlots: 3 });
    assert.equal(overMany.files.length, 3);
    assert.equal(overMany.error, 'Only 3 additional photos were added; the saved-photo limit is now reached');

    const none = mergeAdvanceOrderPhotoPick({ current: [], incoming: null, availableSlots: 5 });
    assert.deepEqual(none, { files: [], error: '' }, 'a cancelled picker changes nothing');
});

test('AO-01: the Send form picks through a native file input that reads its event', () => {
    assert.doesNotMatch(form, /<TextField[^>]*type="file"/, 'an anvatrix TextField passes no event, so it cannot carry the picker');
    assert.match(form, /<input\s+ref=\{photoInputRef\}\s+type="file"\s+accept="image\/\*"\s+multiple/);
    assert.match(form, /onChange=\{handleFilePick\}/);
    assert.match(form, /const handleFilePick = \(event\) =>/);
    assert.match(form, /incoming: event\?\.target\?\.files/);
    assert.match(form, /onClick=\{\(\) => photoInputRef\.current\?\.click\(\)\}/);
});

test('AO-02: a new spec value is trimmed like the server saves it and refused when empty or too long', () => {
    assert.deepEqual(normalizeNewSpecOptionValue('  18 K   Rose ', 'Gold Carat'), { value: '18 K Rose', error: '' });
    assert.deepEqual(normalizeNewSpecOptionValue('   ', 'Gold Carat'), { value: '', error: 'Enter a gold carat to add' });
    assert.equal(normalizeNewSpecOptionValue(undefined, 'Clarity').error, 'Enter a clarity to add');
    const long = 'x'.repeat(MAX_ADVANCE_ORDER_SPEC_VALUE_LENGTH + 1);
    assert.equal(normalizeNewSpecOptionValue(long, 'Diamond Color').error, 'Keep it to 50 characters or fewer');
    assert.equal(normalizeNewSpecOptionValue('x'.repeat(MAX_ADVANCE_ORDER_SPEC_VALUE_LENGTH), 'Diamond Color').error, '', 'exactly 50 is allowed');
});

test('AO-02: a value the list already holds is found whatever its case or spacing', () => {
    const options = [{ value: '18K', label: '18K' }, { value: 'VVS 1', label: 'VVS 1' }];
    assert.equal(findSpecOption(options, '18k')?.value, '18K');
    assert.equal(findSpecOption(options, ' vvs   1 ')?.value, 'VVS 1');
    assert.equal(findSpecOption(options, '22K'), null);
    assert.equal(findSpecOption(options, ''), null);
    assert.equal(findSpecOption(null, '18K'), null);
});

test('AO-02: each Diamond spec has its own Add, and no hint promises an Add inside the dropdown', () => {
    for (const [key, label] of [['goldCarat', 'Gold Carat'], ['diamondColor', 'Diamond Color'], ['clarity', 'Clarity'], ['goldColor', 'Gold Color']]) {
        assert.match(form, new RegExp(`<SpecSelect\\s+id=\\{fieldId\\('${key}'\\)\\}\\s+label="${label}"[\\s\\S]*?onCreate=\\{createSpec\\(ADVANCE_ORDER_SPEC_OPTION_TYPES\\.${key}\\)\\}`), `${label} gets the add`);
    }
    assert.match(form, /label=\{`Add \$\{label\}`\}/, 'the trigger reads "Add Gold Carat"');
    assert.doesNotMatch(form, /use the Add action in the dropdown/);
    assert.doesNotMatch(form, /createActionLabel|onCreateOption=/, 'no create props handed to a SelectField that ignores them');
});
