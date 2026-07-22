import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import {
    AppButton,
    AppDropdown,
    AppInput,
    AppTextarea,
} from '../../../components/shared/index.js';
import {
    ADVANCE_ORDER_CATEGORY_OPTIONS,
    ADVANCE_ORDER_SPEC_FIELDS,
    ADVANCE_ORDER_SPEC_OPTION_TYPES,
    MAX_ADVANCE_ORDER_UPLOADS,
    advanceOrderSendValuesEqual,
    clearHiddenAdvanceOrderFields,
    countExistingAdvanceOrderUploads,
    createAdvanceOrderSendInitialValues,
    normalizeAdvanceOrderSendPayload,
    normalizeAdvanceOrderSpecOptions,
    validateAdvanceOrderSend,
} from './AdvanceOrderSendForm.rules.js';
import './AdvanceOrderSendForm.css';

const OPTION_GROUP_BY_TYPE = {
    [ADVANCE_ORDER_SPEC_OPTION_TYPES.goldCarat]: 'goldCarat',
    [ADVANCE_ORDER_SPEC_OPTION_TYPES.diamondColor]: 'diamondColor',
    [ADVANCE_ORDER_SPEC_OPTION_TYPES.clarity]: 'clarity',
    [ADVANCE_ORDER_SPEC_OPTION_TYPES.goldColor]: 'goldColor',
};

const FIELD_ORDER = [
    'vendorId',
    'category',
    'productName',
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
    'photos',
    'remark',
];

const RANGE_ERROR_FIELDS = {
    grossWeightMin: ['grossWeightMin', 'grossWeightMax'],
    grossWeightMax: ['grossWeightMin', 'grossWeightMax'],
    netWeightMin: ['netWeightMin', 'netWeightMax'],
    netWeightMax: ['netWeightMin', 'netWeightMax'],
    diamondCaratMin: ['diamondCaratMin', 'diamondCaratMax'],
    diamondCaratMax: ['diamondCaratMin', 'diamondCaratMax'],
};

const toOption = (result, fallbackValue) => {
    const candidate = result?.option ?? result;
    const value = candidate && typeof candidate === 'object'
        ? candidate.value ?? candidate.label
        : candidate;
    const text = String(value ?? fallbackValue ?? '').trim();
    return text ? { value: text, label: String(candidate?.label ?? text).trim() } : null;
};

const appendUniqueOption = (options, option) => {
    if (!option) return options;
    const key = option.value.toLocaleLowerCase();
    return options.some((item) => item.value.toLocaleLowerCase() === key)
        ? options
        : [...options, option];
};

const mergeUniqueOptions = (...lists) => lists
    .flat()
    .reduce((options, option) => appendUniqueOption(options, option), []);

const ensureSelectedOption = (options, value) => {
    const text = String(value ?? '').trim();
    return text ? appendUniqueOption(options, { value: text, label: text }) : options;
};

const normalizeVendors = (vendors, selectedVendorId, selectedVendorName) => {
    const seen = new Set();
    const options = (Array.isArray(vendors) ? vendors : [])
        .map((vendor) => {
            const value = vendor?.value ?? vendor?.id ?? vendor?.vendor_id;
            const label = vendor?.label ?? vendor?.vendor_name ?? vendor?.name;
            if (value === undefined || value === null || !String(label ?? '').trim()) return null;
            return { value: String(value), label: String(label).trim() };
        })
        .filter((option) => {
            if (!option || seen.has(option.value)) return false;
            seen.add(option.value);
            return true;
        });

    const selectedId = String(selectedVendorId ?? '').trim();
    if (selectedId && !seen.has(selectedId)) {
        options.push({
            value: selectedId,
            label: String(selectedVendorName || 'Current vendor').trim(),
        });
    }
    return options;
};

const WeightInput = ({ id, label, field, values, errors, disabled, onChange }) => (
    <AppInput
        id={id}
        label={label}
        type="number"
        value={values[field]}
        onChange={(value) => onChange(field, value)}
        error={errors[field]}
        min="0.001"
        step="0.001"
        inputMode="decimal"
        placeholder="0.000"
        disabled={disabled}
        required
    />
);

export const AdvanceOrderSendForm = ({
    order = {},
    fulfilment = {},
    vendors = [],
    specOptions = {},
    photos = [],
    referencePhotoUrl = '',
    hasReferencePhoto = false,
    existingPhotoCount = 0,
    loadingOptions = false,
    optionsError = null,
    submitting = false,
    submitLabel = 'Send to vendor',
    onCreateSpecOption,
    onSubmit,
    onCancel,
    onDirtyChange,
}) => {
    const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
    const formId = `advance-order-send-${generatedId}`;
    const fieldId = useCallback((field) => `${formId}-${field}`, [formId]);

    const derivedInitialValues = useMemo(
        () => createAdvanceOrderSendInitialValues({ order, fulfilment }),
        [order, fulfilment],
    );
    const initialSignature = JSON.stringify({
        orderKey: [
            order.fy_year,
            order.branch_code,
            order.order_id ?? order.order_no,
        ],
        values: derivedInitialValues,
    });
    const initialValuesRef = useRef(derivedInitialValues);
    const lastInitialSignatureRef = useRef(initialSignature);

    const [values, setValues] = useState(derivedInitialValues);
    const [errors, setErrors] = useState({});
    const [files, setFiles] = useState([]);
    const [previews, setPreviews] = useState([]);
    const [fileSelectionError, setFileSelectionError] = useState('');
    const [internalSubmitting, setInternalSubmitting] = useState(false);
    const [localOptions, setLocalOptions] = useState({
        goldCarat: [],
        diamondColor: [],
        clarity: [],
        goldColor: [],
    });

    useEffect(() => {
        if (lastInitialSignatureRef.current === initialSignature) return;
        lastInitialSignatureRef.current = initialSignature;
        initialValuesRef.current = derivedInitialValues;
        setValues(derivedInitialValues);
        setErrors({});
        setFiles([]);
        setFileSelectionError('');
    }, [derivedInitialValues, initialSignature]);

    useEffect(() => {
        const nextPreviews = files.map((file, index) => ({
            file,
            key: `${file.name}-${file.size}-${file.lastModified}-${index}`,
            url: typeof URL !== 'undefined' && URL.createObjectURL
                ? URL.createObjectURL(file)
                : '',
        }));
        setPreviews(nextPreviews);
        return () => {
            nextPreviews.forEach((preview) => {
                if (preview.url && typeof URL !== 'undefined' && URL.revokeObjectURL) {
                    URL.revokeObjectURL(preview.url);
                }
            });
        };
    }, [files]);

    const dirty = !advanceOrderSendValuesEqual(values, initialValuesRef.current) || files.length > 0;
    useEffect(() => {
        onDirtyChange?.(dirty);
    }, [dirty, onDirtyChange]);
    useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

    const normalizedSpecOptions = useMemo(
        () => normalizeAdvanceOrderSpecOptions(specOptions),
        [specOptions],
    );
    const masterOptions = useMemo(() => ({
        goldCarat: ensureSelectedOption(
            mergeUniqueOptions(normalizedSpecOptions.goldCarat, localOptions.goldCarat),
            values.goldCarat,
        ),
        diamondColor: ensureSelectedOption(
            mergeUniqueOptions(normalizedSpecOptions.diamondColor, localOptions.diamondColor),
            values.diamondColor,
        ),
        clarity: ensureSelectedOption(
            mergeUniqueOptions(normalizedSpecOptions.clarity, localOptions.clarity),
            values.clarity,
        ),
        goldColor: ensureSelectedOption(
            mergeUniqueOptions(normalizedSpecOptions.goldColor, localOptions.goldColor),
            values.goldColor,
        ),
    }), [normalizedSpecOptions, localOptions, values]);

    const vendorOptions = useMemo(() => normalizeVendors(
        vendors,
        values.vendorId,
        fulfilment?.vendor_name || fulfilment?.vendorName,
    ), [vendors, values.vendorId, fulfilment?.vendor_name, fulfilment?.vendorName]);

    const photoRecords = Array.isArray(photos) ? photos : [];
    const savedUploadCount = countExistingAdvanceOrderUploads(photoRecords);
    const availableNewUploadSlots = Math.max(
        0,
        MAX_ADVANCE_ORDER_UPLOADS - savedUploadCount,
    );
    const remainingUploadSlots = Math.max(0, availableNewUploadSlots - files.length);
    const resolvedHasReferencePhoto = Boolean(
        hasReferencePhoto
        || referencePhotoUrl
        || order.photo_id
        || order.photoId
        || fulfilment?.reference_photo_id
        || fulfilment?.referencePhotoId
        || photoRecords.some((photo) => photo?.photo_kind === 'reference'),
    );
    const resolvedExistingPhotoCount = Math.max(
        Number(existingPhotoCount) || 0,
        photoRecords.length,
    );
    const busy = Boolean(submitting || internalSubmitting);

    const updateField = useCallback((field, value) => {
        setValues((current) => ({ ...current, [field]: value }));
        setErrors((current) => {
            const fieldsToClear = RANGE_ERROR_FIELDS[field] || [field];
            if (!fieldsToClear.some((errorField) => current[errorField])) return current;
            const next = { ...current };
            fieldsToClear.forEach((errorField) => delete next[errorField]);
            return next;
        });
    }, []);

    const updateCategory = (category) => {
        setValues((current) => clearHiddenAdvanceOrderFields({
            ...current,
            category,
        }, category));
        setErrors((current) => {
            const next = { ...current };
            delete next.category;
            ADVANCE_ORDER_SPEC_FIELDS.forEach((field) => delete next[field]);
            return next;
        });
    };

    const handleCreateMaster = useCallback((optionType) => async (query) => {
        if (typeof onCreateSpecOption !== 'function') {
            throw new Error('Create option handler is unavailable');
        }
        const result = await onCreateSpecOption(optionType, query);
        const created = toOption(result, query);
        if (!created) throw new Error('Create option returned no value');
        const group = OPTION_GROUP_BY_TYPE[optionType];
        setLocalOptions((current) => ({
            ...current,
            [group]: appendUniqueOption(current[group], created),
        }));
        return created;
    }, [onCreateSpecOption]);

    const handleFilePick = (_, event) => {
        const incoming = Array.from(event?.target?.files || []);
        const invalidFiles = incoming.filter((file) => file.type && !file.type.startsWith('image/'));
        const validFiles = incoming.filter((file) => !file.type || file.type.startsWith('image/'));
        const signatures = new Set(files.map((file) => `${file.name}-${file.size}-${file.lastModified}`));
        const uniqueIncoming = validFiles.filter((file) => {
            const signature = `${file.name}-${file.size}-${file.lastModified}`;
            if (signatures.has(signature)) return false;
            signatures.add(signature);
            return true;
        });
        const combined = [...files, ...uniqueIncoming];
        const slotsBeforePick = Math.max(0, availableNewUploadSlots - files.length);
        const limited = combined.slice(0, availableNewUploadSlots);
        setFiles(limited);
        setErrors((current) => {
            if (!current.photos) return current;
            const next = { ...current };
            delete next.photos;
            return next;
        });

        if (invalidFiles.length) {
            setFileSelectionError('Only image files can be added');
        } else if (combined.length > availableNewUploadSlots) {
            setFileSelectionError(
                slotsBeforePick === 1
                    ? 'Only 1 additional photo was added; the saved-photo limit is now reached'
                    : `Only ${slotsBeforePick} additional photos were added; the saved-photo limit is now reached`,
            );
        } else {
            setFileSelectionError('');
        }
        if (event?.target) event.target.value = '';
    };

    const removeFile = (index) => {
        setFiles((current) => current.filter((_, itemIndex) => itemIndex !== index));
        setFileSelectionError('');
    };

    const focusFirstError = (nextErrors) => {
        const firstField = FIELD_ORDER.find((field) => nextErrors[field]);
        if (!firstField) return;
        window.requestAnimationFrame(() => {
            const element = document.getElementById(fieldId(firstField));
            element?.focus({ preventScroll: false });
            element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        });
    };

    const handleSubmit = async (event) => {
        event.preventDefault();
        const nextErrors = validateAdvanceOrderSend(values, {
            hasReferencePhoto: resolvedHasReferencePhoto,
            existingPhotoCount: resolvedExistingPhotoCount,
            existingUploadCount: savedUploadCount,
            uploadCount: files.length,
        });
        setErrors(nextErrors);
        if (Object.keys(nextErrors).length) {
            focusFirstError(nextErrors);
            return;
        }
        setFileSelectionError('');

        if (typeof onSubmit !== 'function') return;
        setInternalSubmitting(true);
        try {
            await onSubmit(normalizeAdvanceOrderSendPayload(values, files));
        } finally {
            setInternalSubmitting(false);
        }
    };

    const renderWeightRange = ({ includeGross }) => (
        <fieldset className="aosf__section">
            <legend>Weight Range</legend>
            <div className="aosf__grid">
                {includeGross && (
                    <>
                        <WeightInput
                            id={fieldId('grossWeightMin')}
                            label="Gross Weight Minimum"
                            field="grossWeightMin"
                            values={values}
                            errors={errors}
                            disabled={busy}
                            onChange={updateField}
                        />
                        <WeightInput
                            id={fieldId('grossWeightMax')}
                            label="Gross Weight Maximum"
                            field="grossWeightMax"
                            values={values}
                            errors={errors}
                            disabled={busy}
                            onChange={updateField}
                        />
                    </>
                )}
                <WeightInput
                    id={fieldId('netWeightMin')}
                    label="Net Weight Minimum"
                    field="netWeightMin"
                    values={values}
                    errors={errors}
                    disabled={busy}
                    onChange={updateField}
                />
                <WeightInput
                    id={fieldId('netWeightMax')}
                    label="Net Weight Maximum"
                    field="netWeightMax"
                    values={values}
                    errors={errors}
                    disabled={busy}
                    onChange={updateField}
                />
            </div>
        </fieldset>
    );

    const masterHint = typeof onCreateSpecOption === 'function'
        ? 'Search saved values or use the Add action in the dropdown'
        : undefined;
    const optionLoadMessage = optionsError
        ? `Couldn't load saved specification options.${
            typeof onCreateSpecOption === 'function' ? ' You can still add a new value.' : ''
        }`
        : '';

    return (
        <form
            className="aosf"
            onSubmit={handleSubmit}
            noValidate
            aria-busy={busy || undefined}
        >
            <fieldset className="aosf__section">
                <legend>Vendor Brief</legend>
                <div className="aosf__grid">
                    <AppDropdown
                        id={fieldId('vendorId')}
                        label="Vendor"
                        value={values.vendorId}
                        onChange={(value) => updateField('vendorId', value)}
                        options={vendorOptions}
                        placeholder="Select vendor"
                        error={errors.vendorId}
                        disabled={busy}
                        searchable
                        required
                    />
                    <AppDropdown
                        id={fieldId('category')}
                        label="Category"
                        value={values.category}
                        onChange={updateCategory}
                        options={ADVANCE_ORDER_CATEGORY_OPTIONS}
                        placeholder="Select category"
                        error={errors.category}
                        disabled={busy}
                        searchable
                        required
                    />
                    <AppInput
                        id={fieldId('productName')}
                        className="aosf__span"
                        label="Product Name"
                        value={values.productName}
                        onChange={(value) => updateField('productName', value)}
                        placeholder="Enter product name"
                        error={errors.productName}
                        disabled={busy}
                        required
                    />
                </div>
            </fieldset>

            {values.category === 'pjws' && renderWeightRange({ includeGross: true })}
            {values.category === 'gold_plain' && renderWeightRange({ includeGross: false })}

            {values.category === 'diamond' && (
                <fieldset className="aosf__section">
                    <legend>Diamond Specifications</legend>
                    {optionLoadMessage && (
                        <p className="aosf__option-state" role="alert">{optionLoadMessage}</p>
                    )}
                    <div className="aosf__grid">
                        <AppDropdown
                            id={fieldId('goldCarat')}
                            label="Gold Carat"
                            value={values.goldCarat}
                            onChange={(value) => updateField('goldCarat', value)}
                            options={masterOptions.goldCarat}
                            onCreateOption={typeof onCreateSpecOption === 'function'
                                ? handleCreateMaster(ADVANCE_ORDER_SPEC_OPTION_TYPES.goldCarat)
                                : undefined}
                            createActionLabel="Add Gold Carat"
                            createTriggerLabel="Add"
                            createAriaLabel="Add Gold Carat"
                            createActionVariant="text"
                            createInputPlaceholder="Enter new gold carat"
                            createSubmitLabel="Add"
                            searchPlaceholder="Search gold carat"
                            placeholder={loadingOptions ? 'Loading options...' : 'Select gold carat'}
                            hint={masterHint}
                            error={errors.goldCarat}
                            loading={loadingOptions}
                            disabled={busy}
                            searchable
                            required
                        />
                        <AppDropdown
                            id={fieldId('diamondColor')}
                            label="Diamond Color"
                            value={values.diamondColor}
                            onChange={(value) => updateField('diamondColor', value)}
                            options={masterOptions.diamondColor}
                            onCreateOption={typeof onCreateSpecOption === 'function'
                                ? handleCreateMaster(ADVANCE_ORDER_SPEC_OPTION_TYPES.diamondColor)
                                : undefined}
                            createActionLabel="Add Diamond Color"
                            createTriggerLabel="Add"
                            createAriaLabel="Add Diamond Color"
                            createActionVariant="text"
                            createInputPlaceholder="Enter new diamond color"
                            createSubmitLabel="Add"
                            searchPlaceholder="Search diamond color"
                            placeholder={loadingOptions ? 'Loading options...' : 'Select diamond color'}
                            hint={masterHint}
                            error={errors.diamondColor}
                            loading={loadingOptions}
                            disabled={busy}
                            searchable
                            required
                        />
                        <AppDropdown
                            id={fieldId('clarity')}
                            label="Clarity"
                            value={values.clarity}
                            onChange={(value) => updateField('clarity', value)}
                            options={masterOptions.clarity}
                            onCreateOption={typeof onCreateSpecOption === 'function'
                                ? handleCreateMaster(ADVANCE_ORDER_SPEC_OPTION_TYPES.clarity)
                                : undefined}
                            createActionLabel="Add Clarity"
                            createTriggerLabel="Add"
                            createAriaLabel="Add Clarity"
                            createActionVariant="text"
                            createInputPlaceholder="Enter new clarity"
                            createSubmitLabel="Add"
                            searchPlaceholder="Search clarity"
                            placeholder={loadingOptions ? 'Loading options...' : 'Select clarity'}
                            hint={masterHint}
                            error={errors.clarity}
                            loading={loadingOptions}
                            disabled={busy}
                            searchable
                            required
                        />
                        <AppDropdown
                            id={fieldId('goldColor')}
                            label="Gold Color"
                            value={values.goldColor}
                            onChange={(value) => updateField('goldColor', value)}
                            options={masterOptions.goldColor}
                            onCreateOption={typeof onCreateSpecOption === 'function'
                                ? handleCreateMaster(ADVANCE_ORDER_SPEC_OPTION_TYPES.goldColor)
                                : undefined}
                            createActionLabel="Add Gold Color"
                            createTriggerLabel="Add"
                            createAriaLabel="Add Gold Color"
                            createActionVariant="text"
                            createInputPlaceholder="Enter new gold color"
                            createSubmitLabel="Add"
                            searchPlaceholder="Search gold color"
                            placeholder={loadingOptions ? 'Loading options...' : 'Select gold color'}
                            hint={masterHint}
                            error={errors.goldColor}
                            loading={loadingOptions}
                            disabled={busy}
                            searchable
                            required
                        />
                        <WeightInput
                            id={fieldId('diamondCaratMin')}
                            label="Diamond Carat Minimum"
                            field="diamondCaratMin"
                            values={values}
                            errors={errors}
                            disabled={busy}
                            onChange={updateField}
                        />
                        <WeightInput
                            id={fieldId('diamondCaratMax')}
                            label="Diamond Carat Maximum"
                            field="diamondCaratMax"
                            values={values}
                            errors={errors}
                            disabled={busy}
                            onChange={updateField}
                        />
                    </div>
                </fieldset>
            )}

            <fieldset className="aosf__section">
                <legend>Order Photos</legend>
                <div className={`aosf__photo-status ${resolvedHasReferencePhoto ? 'is-included' : 'is-missing'}`}>
                    {referencePhotoUrl && (
                        <img src={referencePhotoUrl} alt="Server reference" />
                    )}
                    <div>
                        <strong>
                            {resolvedHasReferencePhoto
                                ? 'Server reference photo included'
                                : 'No server reference photo'}
                        </strong>
                        <span>
                            {resolvedHasReferencePhoto
                                ? 'It will be sent to the vendor with this brief.'
                                : 'Add at least one photo before sending.'}
                        </span>
                        {resolvedExistingPhotoCount > 0 && (
                            <span>{resolvedExistingPhotoCount} saved order photo(s) will be reused.</span>
                        )}
                        {savedUploadCount > 0 && (
                            <span>
                                {savedUploadCount} of {MAX_ADVANCE_ORDER_UPLOADS} upload slots already used.
                            </span>
                        )}
                    </div>
                </div>

                <AppInput
                    id={fieldId('photos')}
                    className="aosf__file-field"
                    label="Additional Photos"
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handleFilePick}
                    hint={availableNewUploadSlots === 0
                        ? `All ${MAX_ADVANCE_ORDER_UPLOADS} upload slots are already used by saved photos`
                        : `${resolvedHasReferencePhoto || resolvedExistingPhotoCount > 0 ? 'Optional. ' : ''}${remainingUploadSlots} additional photo slot${remainingUploadSlots === 1 ? '' : 's'} remaining`}
                    error={errors.photos || fileSelectionError}
                    disabled={busy || remainingUploadSlots === 0}
                />

                {previews.length > 0 && (
                    <ul className="aosf__photo-list" aria-label="Photos to upload">
                        {previews.map((preview, index) => (
                            <li key={preview.key} className="aosf__photo-item">
                                {preview.url && <img src={preview.url} alt="" />}
                                <span title={preview.file.name}>{preview.file.name}</span>
                                <AppButton
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => removeFile(index)}
                                    disabled={busy}
                                    aria-label={`Remove ${preview.file.name}`}
                                >
                                    Remove
                                </AppButton>
                            </li>
                        ))}
                    </ul>
                )}
            </fieldset>

            <fieldset className="aosf__section">
                <legend>Vendor Note</legend>
                <AppTextarea
                    id={fieldId('remark')}
                    label="Remark"
                    value={values.remark}
                    onChange={(value) => updateField('remark', value)}
                    placeholder="Add making, finish, delivery, or matching instructions"
                    error={errors.remark}
                    disabled={busy}
                    rows={3}
                    required
                />
            </fieldset>

            <div className="aosf__actions">
                <AppButton
                    variant="secondary"
                    onClick={onCancel}
                    disabled={busy}
                >
                    Cancel
                </AppButton>
                <AppButton
                    type="submit"
                    variant="primary"
                    loading={busy}
                    disabled={typeof onSubmit !== 'function'}
                >
                    {submitLabel}
                </AppButton>
            </div>
        </form>
    );
};

export default AdvanceOrderSendForm;
