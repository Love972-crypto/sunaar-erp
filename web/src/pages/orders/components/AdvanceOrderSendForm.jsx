import { SelectField, TextField } from "../../../anvatrix/Fields.jsx";import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import {
  ADVANCE_ORDER_CATEGORY_OPTIONS,
  ADVANCE_ORDER_SPEC_FIELDS,
  ADVANCE_ORDER_SPEC_OPTION_TYPES,
  MAX_ADVANCE_ORDER_SPEC_VALUE_LENGTH,
  MAX_ADVANCE_ORDER_UPLOADS,
  advanceOrderSendValuesEqual,
  clearHiddenAdvanceOrderFields,
  countExistingAdvanceOrderUploads,
  createAdvanceOrderSendInitialValues,
  findSpecOption,
  mergeAdvanceOrderPhotoPick,
  normalizeAdvanceOrderSendPayload,
  normalizeAdvanceOrderSpecOptions,
  normalizeNewSpecOptionValue,
  validateAdvanceOrderSend } from
'./AdvanceOrderSendForm.rules.js';

import { Button } from '../../../anvatrix/Button.jsx';
import { getApiErrorMessage } from '../../../utils/errorText.js';


const OPTION_GROUP_BY_TYPE = {
  [ADVANCE_ORDER_SPEC_OPTION_TYPES.goldCarat]: 'goldCarat',
  [ADVANCE_ORDER_SPEC_OPTION_TYPES.diamondColor]: 'diamondColor',
  [ADVANCE_ORDER_SPEC_OPTION_TYPES.clarity]: 'clarity',
  [ADVANCE_ORDER_SPEC_OPTION_TYPES.goldColor]: 'goldColor'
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
'remark'];


const RANGE_ERROR_FIELDS = {
  grossWeightMin: ['grossWeightMin', 'grossWeightMax'],
  grossWeightMax: ['grossWeightMin', 'grossWeightMax'],
  netWeightMin: ['netWeightMin', 'netWeightMax'],
  netWeightMax: ['netWeightMin', 'netWeightMax'],
  diamondCaratMin: ['diamondCaratMin', 'diamondCaratMax'],
  diamondCaratMax: ['diamondCaratMin', 'diamondCaratMax']
};

const toOption = (result, fallbackValue) => {
  const candidate = result?.option ?? result;
  const value = candidate && typeof candidate === 'object' ?
  candidate.value ?? candidate.label :
  candidate;
  const text = String(value ?? fallbackValue ?? '').trim();
  return text ? { value: text, label: String(candidate?.label ?? text).trim() } : null;
};

const appendUniqueOption = (options, option) => {
  if (!option) return options;
  const key = option.value.toLocaleLowerCase();
  return options.some((item) => item.value.toLocaleLowerCase() === key) ?
  options :
  [...options, option];
};

const mergeUniqueOptions = (...lists) => lists.
flat().
reduce((options, option) => appendUniqueOption(options, option), []);

const ensureSelectedOption = (options, value) => {
  const text = String(value ?? '').trim();
  return text ? appendUniqueOption(options, { value: text, label: text }) : options;
};

const normalizeVendors = (vendors, selectedVendorId, selectedVendorName) => {
  const seen = new Set();
  const options = (Array.isArray(vendors) ? vendors : []).
  map((vendor) => {
    const value = vendor?.value ?? vendor?.id ?? vendor?.vendor_id;
    const label = vendor?.label ?? vendor?.vendor_name ?? vendor?.name;
    if (value === undefined || value === null || !String(label ?? '').trim()) return null;
    return { value: String(value), label: String(label).trim() };
  }).
  filter((option) => {
    if (!option || seen.has(option.value)) return false;
    seen.add(option.value);
    return true;
  });

  const selectedId = String(selectedVendorId ?? '').trim();
  if (selectedId && !seen.has(selectedId)) {
    options.push({
      value: selectedId,
      label: String(selectedVendorName || 'Current vendor').trim()
    });
  }
  return options;
};

const WeightInput = ({ id, label, field, values, errors, disabled, onChange }) =>
<TextField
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
  required />;


/* The first control inside a field's wrapper: the anvatrix SelectField takes
   no id, so the Send form ids a wrapper and focuses what is inside it. */
const FOCUSABLE = 'input:not([type="hidden"]), textarea, button, [role="combobox"]';
const focusTarget = (element) => element?.matches?.(FOCUSABLE) ? element : element?.querySelector?.(FOCUSABLE);

const addRow = { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 'var(--space-2)', minWidth: 0 };
const addField = { flex: '1 1 10rem', minWidth: 0 };
const specCell = { display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 };
const startAligned = { alignSelf: 'flex-start' };

/* A Diamond spec picker with its own "Add Gold Carat" (AO-02, restored
   25-Sep-2026). The old dropdown had a create row; the anvatrix SelectField
   has none, so the add sits under it: the trigger opens a one-line field
   whose Add saves the value to the shared master list and selects it. A
   value the list already holds (any case or spacing) is selected with no
   request. Without a create handler (not inventory) there is no trigger. */
const SpecSelect = ({ id, label, value, options, onChange, onCreate, loading, error, disabled }) => {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [addError, setAddError] = useState('');
  const [saving, setSaving] = useState(false);
  const cellRef = useRef(null);
  const triggerRef = useRef(null);
  const noun = label.toLocaleLowerCase();

  const close = (focus) => {
    setAdding(false);
    setDraft('');
    setAddError('');
    window.requestAnimationFrame(() => {
      if (focus === 'trigger') triggerRef.current?.focus();
      else if (focus === 'select') cellRef.current?.querySelector('[role="combobox"]')?.focus();
    });
  };

  const submit = async () => {
    const { value: next, error: invalid } = normalizeNewSpecOptionValue(draft, label);
    if (invalid) {
      setAddError(invalid);
      return;
    }
    const existing = findSpecOption(options, next);
    if (existing) {
      onChange(existing.value);
      close('select');
      return;
    }
    setSaving(true);
    try {
      const created = await onCreate(next);
      onChange(created.value);
      close('select');
    } catch (createError) {
      setAddError(getApiErrorMessage(createError, `Could not add this ${noun}. Try again.`));
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (event) => {
    /* Enter adds the value instead of submitting the whole brief; Escape
       closes the add row, not the drawer around the form. */
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!saving) submit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (!saving) close('trigger');
    }
  };

  return (
    <div id={id} ref={cellRef} style={specCell}>
      <SelectField
        label={label}
        value={value}
        onChange={onChange}
        options={options}
        placeholder={loading ? 'Loading options...' : `Select ${noun}`}
        error={error}
        disabled={disabled} />

      {onCreate && adding ?
      <div style={addRow} data-phone-row="">
          <div style={addField}>
            <TextField
            aria-label={`New ${label}`}
            placeholder={`Enter new ${noun}`}
            value={draft}
            onChange={(next) => {
              setDraft(next);
              if (addError) setAddError('');
            }}
            onKeyDown={onKeyDown}
            error={addError}
            maxLength={MAX_ADVANCE_ORDER_SPEC_VALUE_LENGTH}
            disabled={saving}
            autoFocus />

          </div>
          <Button label="Add" aria-label={`Add ${label}`} variant="secondary" onClick={submit} loading={saving} />
          <Button label="Cancel" aria-label={`Cancel adding ${label}`} variant="ghost" onClick={() => close('trigger')} disabled={saving} />
        </div> :
      null}
      {onCreate && !adding ?
      <Button
        ref={triggerRef}
        label={`Add ${label}`}
        icon="plus"
        variant="ghost"
        size="sm"
        style={startAligned}
        onClick={() => setAdding(true)}
        disabled={disabled} /> :
      null}
    </div>);

};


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
  onDirtyChange
}) => {
  const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const formId = `advance-order-send-${generatedId}`;
  const fieldId = useCallback((field) => `${formId}-${field}`, [formId]);

  const derivedInitialValues = useMemo(
    () => createAdvanceOrderSendInitialValues({ order, fulfilment }),
    [order, fulfilment]
  );
  const initialSignature = JSON.stringify({
    orderKey: [
    order.fy_year,
    order.branch_code,
    order.order_id ?? order.order_no],

    values: derivedInitialValues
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
    goldColor: []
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
      url: typeof URL !== 'undefined' && URL.createObjectURL ?
      URL.createObjectURL(file) :
      ''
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
    [specOptions]
  );
  const masterOptions = useMemo(() => ({
    goldCarat: ensureSelectedOption(
      mergeUniqueOptions(normalizedSpecOptions.goldCarat, localOptions.goldCarat),
      values.goldCarat
    ),
    diamondColor: ensureSelectedOption(
      mergeUniqueOptions(normalizedSpecOptions.diamondColor, localOptions.diamondColor),
      values.diamondColor
    ),
    clarity: ensureSelectedOption(
      mergeUniqueOptions(normalizedSpecOptions.clarity, localOptions.clarity),
      values.clarity
    ),
    goldColor: ensureSelectedOption(
      mergeUniqueOptions(normalizedSpecOptions.goldColor, localOptions.goldColor),
      values.goldColor
    )
  }), [normalizedSpecOptions, localOptions, values]);

  const vendorOptions = useMemo(() => normalizeVendors(
    vendors,
    values.vendorId,
    fulfilment?.vendor_name || fulfilment?.vendorName
  ), [vendors, values.vendorId, fulfilment?.vendor_name, fulfilment?.vendorName]);

  const photoRecords = Array.isArray(photos) ? photos : [];
  const savedUploadCount = countExistingAdvanceOrderUploads(photoRecords);
  const availableNewUploadSlots = Math.max(
    0,
    MAX_ADVANCE_ORDER_UPLOADS - savedUploadCount
  );
  const remainingUploadSlots = Math.max(0, availableNewUploadSlots - files.length);
  const resolvedHasReferencePhoto = Boolean(
    hasReferencePhoto ||
    referencePhotoUrl ||
    order.photo_id ||
    order.photoId ||
    fulfilment?.reference_photo_id ||
    fulfilment?.referencePhotoId ||
    photoRecords.some((photo) => photo?.photo_kind === 'reference')
  );
  const resolvedExistingPhotoCount = Math.max(
    Number(existingPhotoCount) || 0,
    photoRecords.length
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
      category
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
      [group]: appendUniqueOption(current[group], created)
    }));
    return created;
  }, [onCreateSpecOption]);

  /* AO-01 (restored 25-Sep-2026): the picker is a native file input the
     "Choose photos" button opens. It had been an anvatrix TextField, whose
     onChange passes the value and no event, so no file was ever read and an
     order without a server photo could not be sent. */
  const photoInputRef = useRef(null);
  const handleFilePick = (event) => {
    const picked = mergeAdvanceOrderPhotoPick({
      current: files,
      incoming: event?.target?.files,
      availableSlots: availableNewUploadSlots
    });
    setFiles(picked.files);
    setErrors((current) => {
      if (!current.photos) return current;
      const next = { ...current };
      delete next.photos;
      return next;
    });
    setFileSelectionError(picked.error);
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
      const element = focusTarget(document.getElementById(fieldId(firstField)));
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
      uploadCount: files.length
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

  const renderWeightRange = ({ includeGross }) =>
  <fieldset className="aosf__section">
            <legend>Weight Range</legend>
            <div className="aosf__grid">
                {includeGross &&
      <>
                        <WeightInput
          id={fieldId('grossWeightMin')}
          label="Gross Weight Minimum"
          field="grossWeightMin"
          values={values}
          errors={errors}
          disabled={busy}
          onChange={updateField} />
        
                        <WeightInput
          id={fieldId('grossWeightMax')}
          label="Gross Weight Maximum"
          field="grossWeightMax"
          values={values}
          errors={errors}
          disabled={busy}
          onChange={updateField} />
        
                    </>
      }
                <WeightInput
        id={fieldId('netWeightMin')}
        label="Net Weight Minimum"
        field="netWeightMin"
        values={values}
        errors={errors}
        disabled={busy}
        onChange={updateField} />
      
                <WeightInput
        id={fieldId('netWeightMax')}
        label="Net Weight Maximum"
        field="netWeightMax"
        values={values}
        errors={errors}
        disabled={busy}
        onChange={updateField} />
      
            </div>
        </fieldset>;


  const createSpec = typeof onCreateSpecOption === 'function' ?
  (optionType) => handleCreateMaster(optionType) :
  () => undefined;
  const photoFieldId = fieldId('photos');
  const photoError = errors.photos || fileSelectionError;
  const photoHelp = availableNewUploadSlots === 0 ?
  `All ${MAX_ADVANCE_ORDER_UPLOADS} upload slots are already used by saved photos` :
  `${resolvedHasReferencePhoto || resolvedExistingPhotoCount > 0 ? 'Optional. ' : ''}${remainingUploadSlots} additional photo slot${remainingUploadSlots === 1 ? '' : 's'} remaining`;
  const optionLoadMessage = optionsError ?
  `Couldn't load saved specification options.${
  typeof onCreateSpecOption === 'function' ? ' You can still add a new value.' : ''}` :

  '';

  return (
    <form
      className="aosf"
      onSubmit={handleSubmit}
      noValidate
      aria-busy={busy || undefined}>
      
            <fieldset className="aosf__section">
                <legend>Vendor Brief</legend>
                <div className="aosf__grid">
                    <div id={fieldId('vendorId')} style={specCell}>
                        <SelectField
              label="Vendor"
              value={values.vendorId}
              onChange={(value) => updateField('vendorId', value)}
              options={vendorOptions}
              placeholder="Select vendor"
              error={errors.vendorId}
              disabled={busy} />
            
                    </div>
                    <div id={fieldId('category')} style={specCell}>
                        <SelectField
              label="Category"
              value={values.category}
              onChange={updateCategory}
              options={ADVANCE_ORDER_CATEGORY_OPTIONS}
              placeholder="Select category"
              error={errors.category}
              disabled={busy} />
            
                    </div>
                    <TextField
            id={fieldId('productName')}
            className="aosf__span"
            label="Product Name"
            value={values.productName}
            onChange={(value) => updateField('productName', value)}
            placeholder="Enter product name"
            error={errors.productName}
            disabled={busy}
            required />
          
                </div>
            </fieldset>

            {values.category === 'pjws' && renderWeightRange({ includeGross: true })}
            {values.category === 'gold_plain' && renderWeightRange({ includeGross: false })}

            {values.category === 'diamond' &&
      <fieldset className="aosf__section">
                    <legend>Diamond Specifications</legend>
                    {optionLoadMessage &&
        <p className="aosf__option-state" role="alert">{optionLoadMessage}</p>
        }
                    <div className="aosf__grid">
                        <SpecSelect
            id={fieldId('goldCarat')}
            label="Gold Carat"
            value={values.goldCarat}
            onChange={(value) => updateField('goldCarat', value)}
            options={masterOptions.goldCarat}
            onCreate={createSpec(ADVANCE_ORDER_SPEC_OPTION_TYPES.goldCarat)}
            loading={loadingOptions}
            error={errors.goldCarat}
            disabled={busy} />
          
                        <SpecSelect
            id={fieldId('diamondColor')}
            label="Diamond Color"
            value={values.diamondColor}
            onChange={(value) => updateField('diamondColor', value)}
            options={masterOptions.diamondColor}
            onCreate={createSpec(ADVANCE_ORDER_SPEC_OPTION_TYPES.diamondColor)}
            loading={loadingOptions}
            error={errors.diamondColor}
            disabled={busy} />
          
                        <SpecSelect
            id={fieldId('clarity')}
            label="Clarity"
            value={values.clarity}
            onChange={(value) => updateField('clarity', value)}
            options={masterOptions.clarity}
            onCreate={createSpec(ADVANCE_ORDER_SPEC_OPTION_TYPES.clarity)}
            loading={loadingOptions}
            error={errors.clarity}
            disabled={busy} />
          
                        <SpecSelect
            id={fieldId('goldColor')}
            label="Gold Color"
            value={values.goldColor}
            onChange={(value) => updateField('goldColor', value)}
            options={masterOptions.goldColor}
            onCreate={createSpec(ADVANCE_ORDER_SPEC_OPTION_TYPES.goldColor)}
            loading={loadingOptions}
            error={errors.goldColor}
            disabled={busy} />
          
                        <WeightInput
            id={fieldId('diamondCaratMin')}
            label="Diamond Carat Minimum"
            field="diamondCaratMin"
            values={values}
            errors={errors}
            disabled={busy}
            onChange={updateField} />
          
                        <WeightInput
            id={fieldId('diamondCaratMax')}
            label="Diamond Carat Maximum"
            field="diamondCaratMax"
            values={values}
            errors={errors}
            disabled={busy}
            onChange={updateField} />
          
                    </div>
                </fieldset>
      }

            <fieldset className="aosf__section">
                <legend>Order Photos</legend>
                <div className={`aosf__photo-status ${resolvedHasReferencePhoto ? 'is-included' : 'is-missing'}`}>
                    {referencePhotoUrl &&
          <img src={referencePhotoUrl} alt="Server reference" />
          }
                    <div>
                        <strong>
                            {resolvedHasReferencePhoto ?
              'Server reference photo included' :
              'No server reference photo'}
                        </strong>
                        <span>
                            {resolvedHasReferencePhoto ?
              'It will be sent to the vendor with this brief.' :
              'Add at least one photo before sending.'}
                        </span>
                        {resolvedExistingPhotoCount > 0 &&
            <span>{resolvedExistingPhotoCount} saved order photo(s) will be reused.</span>
            }
                        {savedUploadCount > 0 &&
            <span>
                                {savedUploadCount} of {MAX_ADVANCE_ORDER_UPLOADS} upload slots already used.
                            </span>
            }
                    </div>
                </div>

                <div
          className={`ax-field aosf__file-field${photoError ? ' ax-field-invalid' : ''}`}
          role="group"
          aria-labelledby={`${photoFieldId}-label`}>
          
                    <span className="ax-field-label" id={`${photoFieldId}-label`}>Additional Photos</span>
                    <Button
            id={photoFieldId}
            label={files.length ? 'Add more photos' : 'Choose photos'}
            icon="plus"
            variant="secondary"
            style={startAligned}
            onClick={() => photoInputRef.current?.click()}
            disabled={busy || remainingUploadSlots === 0}
            aria-describedby={photoError ? `${photoFieldId}-error` : `${photoFieldId}-help`} />
          
                    <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            tabIndex={-1}
            aria-label="Additional photos"
            data-testid="aosf-photo-input"
            onChange={handleFilePick} />
          
                    {photoError ?
          <div className="ax-field-error" id={`${photoFieldId}-error`} role="alert">{photoError}</div> :
          <div className="ax-field-help" id={`${photoFieldId}-help`}>{photoHelp}</div>}
                </div>

                {previews.length > 0 &&
        <ul className="aosf__photo-list" aria-label="Photos to upload">
                        {previews.map((preview, index) =>
          <li key={preview.key} className="aosf__photo-item">
                                {preview.url && <img src={preview.url} alt="" />}
                                <span title={preview.file.name}>{preview.file.name}</span>
                                <Button
              variant="ghost"
              size="sm"
              onClick={() => removeFile(index)}
              disabled={busy}
              aria-label={`Remove ${preview.file.name}`}>
              
                                    Remove
                                </Button>
                            </li>
          )}
                    </ul>
        }
            </fieldset>

            <fieldset className="aosf__section">
                <legend>Vendor Note</legend>
                <TextField multiline
          id={fieldId('remark')}
          label="Remark"
          value={values.remark}
          onChange={(value) => updateField('remark', value)}
          placeholder="Add making, finish, delivery, or matching instructions"
          error={errors.remark}
          disabled={busy}
          rows={3}
          required />
        
            </fieldset>

            <div className="aosf__actions">
                <Button
          variant="secondary"
          onClick={onCancel}
          disabled={busy}>
          
                    Cancel
                </Button>
                <Button
          type="submit"
          variant="primary"
          loading={busy}
          disabled={typeof onSubmit !== 'function'}>
          
                    {submitLabel}
                </Button>
            </div>
        </form>);

};

export default AdvanceOrderSendForm;