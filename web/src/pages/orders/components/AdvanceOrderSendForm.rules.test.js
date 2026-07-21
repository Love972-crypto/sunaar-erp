import test from 'node:test';
import assert from 'node:assert/strict';

import {
    clearHiddenAdvanceOrderFields,
    countExistingAdvanceOrderUploads,
    createAdvanceOrderSendInitialValues,
    normalizeAdvanceOrderCategory,
    normalizeAdvanceOrderSendPayload,
    normalizeAdvanceOrderSpecOptions,
    validateAdvanceOrderSend,
} from './AdvanceOrderSendForm.rules.js';

const base = {
    vendorId: '7',
    productName: 'Antique Necklace',
    category: 'pjws',
    grossWeightMin: '10.125',
    grossWeightMax: '12.500',
    netWeightMin: '8.125',
    netWeightMax: '9.500',
    goldCarat: '',
    diamondColor: '',
    clarity: '',
    goldColor: '',
    diamondCaratMin: '',
    diamondCaratMax: '',
    remark: 'Match the reference finish',
};

test('normalizes Antique to the canonical PJWS category', () => {
    assert.equal(normalizeAdvanceOrderCategory('Antique Jewellery'), 'pjws');
    assert.equal(normalizeAdvanceOrderCategory('Gold-Plain'), 'gold_plain');
    assert.equal(normalizeAdvanceOrderCategory('Diamond'), 'diamond');
});

test('saved fulfilment values prefill before source values', () => {
    const values = createAdvanceOrderSendInitialValues({
        order: {
            product: 'Source product',
            category: 'gold_plain',
            specifications: { netWeightMin: '4', netWeightMax: '5' },
        },
        fulfilment: {
            vendor_id: 9,
            product_name: 'Saved product',
            category: 'diamond',
            specifications: {
                goldCarat: '18K',
                diamondColor: 'F',
                clarity: 'VS1',
                goldColor: 'Rose',
                diamondCaratMin: '0.50',
                diamondCaratMax: '0.75',
            },
            inventory_remark: 'Saved brief',
        },
    });

    assert.equal(values.vendorId, '9');
    assert.equal(values.productName, 'Saved product');
    assert.equal(values.category, 'diamond');
    assert.equal(values.goldCarat, '18K');
    assert.equal(values.netWeightMin, '');
    assert.equal(values.remark, 'Saved brief');
});

test('unsent orders tolerate an explicit null fulfilment snapshot', () => {
    const values = createAdvanceOrderSendInitialValues({
        order: { product: 'Server product name', category: 'Gold Plain' },
        fulfilment: null,
    });

    assert.equal(values.productName, 'Server product name');
    assert.equal(values.category, 'gold_plain');
});

test('changing category clears every hidden specification field', () => {
    const next = clearHiddenAdvanceOrderFields({
        ...base,
        goldCarat: '22K',
        diamondColor: 'D',
        clarity: 'VVS1',
        goldColor: 'Yellow',
        diamondCaratMin: '1',
        diamondCaratMax: '2',
    }, 'gold_plain');

    assert.equal(next.grossWeightMin, '');
    assert.equal(next.netWeightMin, '8.125');
    assert.equal(next.goldCarat, '');
    assert.equal(next.diamondCaratMax, '');
});

test('PJWS validation accepts positive three-decimal ranges and a server photo', () => {
    assert.deepEqual(
        validateAdvanceOrderSend(base, { hasReferencePhoto: true }),
        {},
    );
});

test('validation rejects zero, more than three decimals, and inverted ranges', () => {
    const errors = validateAdvanceOrderSend({
        ...base,
        grossWeightMin: '0',
        grossWeightMax: '1.2345',
        netWeightMin: '10',
        netWeightMax: '9',
    }, { uploadCount: 1 });

    assert.match(errors.grossWeightMin, /greater than 0/);
    assert.match(errors.grossWeightMax, /3 decimal places/);
    assert.match(errors.netWeightMax, /at least the minimum/);
});

test('Gold Plain requires only its net-weight range', () => {
    const errors = validateAdvanceOrderSend({
        ...clearHiddenAdvanceOrderFields(base, 'gold_plain'),
        category: 'gold_plain',
    }, { existingPhotoCount: 1 });

    assert.deepEqual(errors, {});
});

test('Diamond requires four master values and its carat range', () => {
    const diamond = {
        ...clearHiddenAdvanceOrderFields(base, 'diamond'),
        category: 'diamond',
        goldCarat: '18K',
        diamondColor: 'F',
        clarity: 'VS1',
        goldColor: 'White',
        diamondCaratMin: '0.25',
        diamondCaratMax: '0.75',
    };

    assert.deepEqual(validateAdvanceOrderSend(diamond, { uploadCount: 1 }), {});
    assert.equal(
        validateAdvanceOrderSend({ ...diamond, clarity: '' }, { uploadCount: 1 }).clarity,
        'Clarity is required',
    );
});

test('photo validation counts reference and saved fulfilment photos', () => {
    assert.match(validateAdvanceOrderSend(base).photos, /Add a photo/);
    assert.equal(validateAdvanceOrderSend(base, { hasReferencePhoto: true }).photos, undefined);
    assert.equal(validateAdvanceOrderSend(base, { existingPhotoCount: 2 }).photos, undefined);
    assert.equal(validateAdvanceOrderSend(base, { uploadCount: 1 }).photos, undefined);
});

test('saved uploads consume the five-photo allowance while reference photos do not', () => {
    const savedUploadCount = countExistingAdvanceOrderUploads([
        { id: 1, photo_kind: 'reference' },
        { id: 2, photo_kind: 'upload' },
        { id: 3, photoKind: 'upload' },
        { id: 4 },
    ]);

    assert.equal(savedUploadCount, 3);
    assert.equal(validateAdvanceOrderSend(base, {
        hasReferencePhoto: true,
        existingUploadCount: savedUploadCount,
        uploadCount: 2,
    }).photos, undefined);
    assert.match(validateAdvanceOrderSend(base, {
        hasReferencePhoto: true,
        existingUploadCount: savedUploadCount,
        uploadCount: 3,
    }).photos, /within 5 photos/);
});

test('normalized payload is flat and nulls hidden category fields', () => {
    const file = { name: 'reference.webp' };
    const payload = normalizeAdvanceOrderSendPayload(base, [file]);

    assert.equal(payload.category, 'pjws');
    assert.equal(payload.grossWeightMin, 10.125);
    assert.equal(payload.netWeightMax, 9.5);
    assert.equal(payload.goldCarat, null);
    assert.equal(payload.diamondCaratMax, null);
    assert.deepEqual(payload.files, [file]);
});

test('spec option normalization follows the API shape and removes case-insensitive duplicates', () => {
    const options = normalizeAdvanceOrderSpecOptions({
        goldCarat: [{ id: 1, value: '18K' }, { id: 2, value: '18k' }],
        diamondColor: [{ id: 3, value: 'F' }],
        clarity: [{ id: 4, value: 'VS1' }],
        goldColor: [{ id: 5, value: 'Rose' }],
    });

    assert.deepEqual(options.goldCarat, [{ value: '18K', label: '18K' }]);
    assert.equal(options.diamondColor[0].value, 'F');
    assert.equal(options.clarity[0].value, 'VS1');
    assert.equal(options.goldColor[0].value, 'Rose');
});
