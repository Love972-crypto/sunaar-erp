export const MAX_ADVANCE_ORDER_UPLOADS = 5;

export const countExistingAdvanceOrderUploads = (photos = []) => (
    (Array.isArray(photos) ? photos : []).filter((photo) => {
        if (!photo) return false;
        const kind = String(photo.photo_kind ?? photo.photoKind ?? '')
            .trim()
            .toLocaleLowerCase();
        return kind !== 'reference';
    }).length
);

export const ADVANCE_ORDER_CATEGORY_OPTIONS = [
    { value: 'pjws', label: 'PJWS Jewellery' },
    { value: 'diamond', label: 'Diamond' },
    { value: 'gold_plain', label: 'Gold Plain' },
];

export const ADVANCE_ORDER_SPEC_OPTION_TYPES = {
    goldCarat: 'gold_carat',
    diamondColor: 'diamond_color',
    clarity: 'clarity',
    goldColor: 'gold_color',
};

export const ADVANCE_ORDER_SPEC_FIELDS = [
    'grossWeightMin',
    'grossWeightMax',
    'netWeightMin',
    'netWeightMax',
    'goldCarat',
    'diamondColor',
    'clarity',
    'goldColor',
    'diamondCaratMin',
    'diamondCaratMax',
];

const CATEGORY_FIELDS = {
    pjws: ['grossWeightMin', 'grossWeightMax', 'netWeightMin', 'netWeightMax'],
    gold_plain: ['netWeightMin', 'netWeightMax'],
    diamond: [
        'goldCarat',
        'diamondColor',
        'clarity',
        'goldColor',
        'diamondCaratMin',
        'diamondCaratMax',
    ],
};

const NUMERIC_FIELDS = {
    grossWeightMin: 'Gross weight minimum',
    grossWeightMax: 'Gross weight maximum',
    netWeightMin: 'Net weight minimum',
    netWeightMax: 'Net weight maximum',
    diamondCaratMin: 'Diamond carat minimum',
    diamondCaratMax: 'Diamond carat maximum',
};

const TEXT_SPEC_FIELDS = {
    goldCarat: 'Gold carat',
    diamondColor: 'Diamond color',
    clarity: 'Clarity',
    goldColor: 'Gold color',
};

const MIN_MAX_PAIRS = [
    ['grossWeightMin', 'grossWeightMax', 'Gross weight'],
    ['netWeightMin', 'netWeightMax', 'Net weight'],
    ['diamondCaratMin', 'diamondCaratMax', 'Diamond carat'],
];

const firstPresent = (...values) => values.find((value) => (
    value !== undefined && value !== null && String(value).trim() !== ''
));

const asFieldValue = (value) => (
    value === undefined || value === null ? '' : String(value)
);

const asTrimmedValue = (value) => String(value ?? '').trim();

export const normalizeAdvanceOrderCategory = (value) => {
    const normalized = asTrimmedValue(value)
        .toLocaleLowerCase()
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ');

    if (['pjws', 'pjws jewellery', 'antique', 'antique jewellery'].includes(normalized)) {
        return 'pjws';
    }
    if (['gold plain', 'plain gold', 'goldplain'].includes(normalized)) {
        return 'gold_plain';
    }
    if (normalized === 'diamond') return 'diamond';
    return '';
};

const readSpecValue = (field, snakeField, order, fulfilment, specifications) => firstPresent(
    specifications?.[field],
    specifications?.[snakeField],
    fulfilment?.[field],
    fulfilment?.[snakeField],
    order?.[field],
    order?.[snakeField],
);

export const clearHiddenAdvanceOrderFields = (values, category = values?.category) => {
    const canonicalCategory = normalizeAdvanceOrderCategory(category);
    const visibleFields = new Set(CATEGORY_FIELDS[canonicalCategory] || []);
    const next = { ...values, category: canonicalCategory };

    ADVANCE_ORDER_SPEC_FIELDS.forEach((field) => {
        if (!visibleFields.has(field)) next[field] = '';
    });
    return next;
};

export const createAdvanceOrderSendInitialValues = ({ order = {}, fulfilment = {} } = {}) => {
    const sourceOrder = order || {};
    const savedFulfilment = fulfilment || {};
    const specifications = savedFulfilment.specifications || sourceOrder.specifications || {};
    const values = {
        vendorId: asFieldValue(firstPresent(
            savedFulfilment.vendorId,
            savedFulfilment.vendor_id,
            sourceOrder.vendorId,
            sourceOrder.vendor_id,
        )),
        productName: asFieldValue(firstPresent(
            savedFulfilment.productName,
            savedFulfilment.product_name,
            savedFulfilment.requestedProductName,
            savedFulfilment.requested_product_name,
            sourceOrder.product,
            sourceOrder.productName,
            sourceOrder.product_name,
            sourceOrder.sourceProductName,
            sourceOrder.source_product_name,
        )),
        category: normalizeAdvanceOrderCategory(firstPresent(
            savedFulfilment.category,
            specifications.category,
            sourceOrder.category,
        )),
        grossWeightMin: asFieldValue(readSpecValue(
            'grossWeightMin', 'gross_weight_min', sourceOrder, savedFulfilment, specifications,
        )),
        grossWeightMax: asFieldValue(readSpecValue(
            'grossWeightMax', 'gross_weight_max', sourceOrder, savedFulfilment, specifications,
        )),
        netWeightMin: asFieldValue(readSpecValue(
            'netWeightMin', 'net_weight_min', sourceOrder, savedFulfilment, specifications,
        )),
        netWeightMax: asFieldValue(readSpecValue(
            'netWeightMax', 'net_weight_max', sourceOrder, savedFulfilment, specifications,
        )),
        goldCarat: asFieldValue(readSpecValue(
            'goldCarat', 'gold_carat', sourceOrder, savedFulfilment, specifications,
        )),
        diamondColor: asFieldValue(readSpecValue(
            'diamondColor', 'diamond_color', sourceOrder, savedFulfilment, specifications,
        )),
        clarity: asFieldValue(firstPresent(
            specifications.clarity,
            specifications.diamondClarity,
            specifications.diamond_clarity,
            savedFulfilment.clarity,
            savedFulfilment.diamondClarity,
            savedFulfilment.diamond_clarity,
            sourceOrder.clarity,
            sourceOrder.diamond_clarity,
        )),
        goldColor: asFieldValue(readSpecValue(
            'goldColor', 'gold_color', sourceOrder, savedFulfilment, specifications,
        )),
        diamondCaratMin: asFieldValue(readSpecValue(
            'diamondCaratMin', 'diamond_carat_min', sourceOrder, savedFulfilment, specifications,
        )),
        diamondCaratMax: asFieldValue(readSpecValue(
            'diamondCaratMax', 'diamond_carat_max', sourceOrder, savedFulfilment, specifications,
        )),
        remark: asFieldValue(firstPresent(
            savedFulfilment.remark,
            savedFulfilment.inventoryRemark,
            savedFulfilment.inventory_remark,
            savedFulfilment.vendorRemark,
            savedFulfilment.vendor_remark,
            sourceOrder.remark,
        )),
    };

    return clearHiddenAdvanceOrderFields(values, values.category);
};

const isValidThreeDecimalNumber = (value) => {
    const text = asTrimmedValue(value);
    return /^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/.test(text)
        && Number.isFinite(Number(text));
};

export const validateAdvanceOrderSend = (
    values,
    {
        hasReferencePhoto = false,
        existingPhotoCount = 0,
        existingUploadCount = 0,
        uploadCount = 0,
    } = {},
) => {
    const errors = {};
    const category = normalizeAdvanceOrderCategory(values?.category);

    if (!asTrimmedValue(values?.vendorId)) errors.vendorId = 'Vendor is required';
    if (!asTrimmedValue(values?.productName)) errors.productName = 'Product name is required';
    if (!category) errors.category = 'Category is required';
    if (!asTrimmedValue(values?.remark)) errors.remark = 'Vendor remark is required';

    const visibleFields = CATEGORY_FIELDS[category] || [];
    visibleFields.forEach((field) => {
        const label = NUMERIC_FIELDS[field];
        if (label) {
            const rawValue = asTrimmedValue(values?.[field]);
            if (!rawValue) {
                errors[field] = `${label} is required`;
            } else if (!isValidThreeDecimalNumber(rawValue)) {
                errors[field] = `${label} must use up to 3 decimal places`;
            } else if (Number(rawValue) <= 0) {
                errors[field] = `${label} must be greater than 0`;
            }
            return;
        }

        if (TEXT_SPEC_FIELDS[field] && !asTrimmedValue(values?.[field])) {
            errors[field] = `${TEXT_SPEC_FIELDS[field]} is required`;
        }
    });

    MIN_MAX_PAIRS.forEach(([minimumField, maximumField, label]) => {
        if (!visibleFields.includes(minimumField) || !visibleFields.includes(maximumField)) return;
        if (errors[minimumField] || errors[maximumField]) return;
        if (Number(values[minimumField]) > Number(values[maximumField])) {
            errors[maximumField] = `${label} maximum must be at least the minimum`;
        }
    });

    const savedUploads = Math.max(0, Number(existingUploadCount) || 0);
    const newUploads = Math.max(0, Number(uploadCount) || 0);
    if (savedUploads + newUploads > MAX_ADVANCE_ORDER_UPLOADS) {
        errors.photos = `Keep saved and new uploads within ${MAX_ADVANCE_ORDER_UPLOADS} photos in total`;
    } else if (
        !hasReferencePhoto
        && Number(existingPhotoCount) < 1
        && savedUploads < 1
        && newUploads < 1
    ) {
        errors.photos = 'Add a photo because no server reference photo is available';
    }

    return errors;
};

const normalizedNumber = (value) => {
    const numeric = Number(asTrimmedValue(value));
    return Number.isFinite(numeric) ? numeric : null;
};

export const normalizeAdvanceOrderSendPayload = (values, files = []) => {
    const category = normalizeAdvanceOrderCategory(values?.category);
    const visibleFields = new Set(CATEGORY_FIELDS[category] || []);
    const normalized = {
        vendorId: asTrimmedValue(values?.vendorId),
        productName: asTrimmedValue(values?.productName),
        category,
        grossWeightMin: null,
        grossWeightMax: null,
        netWeightMin: null,
        netWeightMax: null,
        goldCarat: null,
        diamondColor: null,
        clarity: null,
        goldColor: null,
        diamondCaratMin: null,
        diamondCaratMax: null,
        remark: asTrimmedValue(values?.remark),
        files: Array.isArray(files) ? files : [],
    };

    Object.keys(NUMERIC_FIELDS).forEach((field) => {
        if (visibleFields.has(field)) normalized[field] = normalizedNumber(values?.[field]);
    });
    Object.keys(TEXT_SPEC_FIELDS).forEach((field) => {
        if (visibleFields.has(field)) normalized[field] = asTrimmedValue(values?.[field]);
    });

    return normalized;
};

const optionList = (items) => {
    const seen = new Set();
    return (Array.isArray(items) ? items : [])
        .map((item) => {
            const value = item && typeof item === 'object'
                ? firstPresent(item.value, item.label, item.name)
                : item;
            const text = asTrimmedValue(value);
            if (!text) return null;
            return { value: text, label: asTrimmedValue(item?.label || text) };
        })
        .filter((option) => {
            if (!option) return false;
            const key = option.value.toLocaleLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
};

export const normalizeAdvanceOrderSpecOptions = (specOptions = {}) => ({
    goldCarat: optionList(specOptions.goldCarat || specOptions.gold_carat),
    diamondColor: optionList(specOptions.diamondColor || specOptions.diamond_color),
    clarity: optionList(specOptions.clarity || specOptions.diamondClarity || specOptions.diamond_clarity),
    goldColor: optionList(specOptions.goldColor || specOptions.gold_color),
});

export const advanceOrderSendValuesEqual = (left, right) => (
    JSON.stringify(left || {}) === JSON.stringify(right || {})
);

/* The server's limit for one saved specification value
   (advanceOrderSpecs.service.js requiredText, max 50). */
export const MAX_ADVANCE_ORDER_SPEC_VALUE_LENGTH = 50;

/** A value typed into "Add Gold Carat" (and the other three): trimmed, inner
 *  spaces collapsed the way the server saves it. An empty or too-long value
 *  is refused here with the reason, before any request. */
export const normalizeNewSpecOptionValue = (raw, label = 'Value') => {
    const value = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!value) return { value: '', error: `Enter a ${label.toLocaleLowerCase()} to add` };
    if (value.length > MAX_ADVANCE_ORDER_SPEC_VALUE_LENGTH) {
        return { value, error: `Keep it to ${MAX_ADVANCE_ORDER_SPEC_VALUE_LENGTH} characters or fewer` };
    }
    return { value, error: '' };
};

/** The saved option that already holds this value, ignoring case and
 *  spacing (the server treats those as the same option), else null. */
export const findSpecOption = (options, value) => {
    const key = String(value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    if (!key) return null;
    return (Array.isArray(options) ? options : []).find((option) => (
        String(option?.value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase() === key
    )) || null;
};

const fileSignature = (file) => `${file?.name}-${file?.size}-${file?.lastModified}`;

/** Photos picked in the Send form: images only, no file twice, never past
 *  the upload slots still free. Returns the kept files and the reason any
 *  picked file was left out ('' when all were kept). */
export const mergeAdvanceOrderPhotoPick = ({ current = [], incoming = [], availableSlots = 0 } = {}) => {
    const kept = Array.isArray(current) ? current : [];
    const picked = Array.from(incoming || []);
    const slots = Math.max(0, Number(availableSlots) || 0);
    const invalid = picked.filter((file) => file?.type && !file.type.startsWith('image/'));
    const images = picked.filter((file) => file && (!file.type || file.type.startsWith('image/')));
    const seen = new Set(kept.map(fileSignature));
    const unique = images.filter((file) => {
        const signature = fileSignature(file);
        if (seen.has(signature)) return false;
        seen.add(signature);
        return true;
    });
    const combined = [...kept, ...unique];
    const freeBeforePick = Math.max(0, slots - kept.length);
    const files = combined.slice(0, slots);
    let error = '';
    if (invalid.length) {
        error = 'Only image files can be added';
    } else if (combined.length > slots) {
        error = freeBeforePick === 1
            ? 'Only 1 additional photo was added; the saved-photo limit is now reached'
            : `Only ${freeBeforePick} additional photos were added; the saved-photo limit is now reached`;
    }
    return { files, error };
};
