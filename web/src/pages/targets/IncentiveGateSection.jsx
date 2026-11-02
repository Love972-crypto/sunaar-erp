import { Section } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { FieldGrid, SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { TargetCard, plainNumber } from './TargetCards.jsx';
import { isBlankValue } from './targetEditorModel.js';
import { GATE_METRICS, GATE_DIRECTIONS, gateCategoryOptions, gateFieldId } from './incentiveGateModel.js';

/* Shared by Set RSO Incentive and all three Set Staff Incentive classes.
 * Uses the same cards and controls; callers own drafts, saves and policy. */
export function IncentiveGateSection({
    id = 'tgx-inc-gates', fieldPrefix = 'inc-gate', cardPrefix = 'tgs-inc-gate',
    gates, heads, editing, busy, errors = {}, onClearError,
    onAdd, onChange, onRemove, staff = false,
}) {
    const disabled = !editing || busy;
    const field = (index, name) => gateFieldId(fieldPrefix, index, name);
    const change = (index, name, patch) => {
        onClearError?.(field(index, name));
        onChange(index, patch);
    };
    const sentence = (row) => {
        const metric = GATE_METRICS.find((item) => item.value === row.gate_metric)?.label || row.gate_metric;
        const category = row.gate_metric === 'store_category_sale'
            ? ` (${row.gate_category ? gateCategoryOptions(row.gate_category, staff).find((item) => item.value === row.gate_category)?.label
                : staff ? heads.find((item) => item.value === row.head_slug)?.label || row.head_slug : 'All categories'})` : '';
        const threshold = isBlankValue(row.threshold_pct) ? MISSING.target : `${plainNumber(row.threshold_pct)}%`;
        const slabs = isBlankValue(row.slabs_down) ? MISSING.target : plainNumber(row.slabs_down);
        const head = heads.find((item) => item.value === row.head_slug)?.label || row.head_slug;
        return row.direction === 'up'
            ? `${metric}${category} ≥ ${threshold} → ${head} climbs ${slabs} slab${Number(row.slabs_down) === 1 ? '' : 's'}`
            : `${metric}${category} below ${threshold} → ${head} drops ${slabs} slab${Number(row.slabs_down) === 1 ? '' : 's'}`;
    };
    return (
        <Section id={id} className="tgs-gates" title="Gates (slab shifts)" sub={`${gates.length} rule${gates.length === 1 ? '' : 's'}`}
            right={editing && <Button label="Add gate" variant="secondary" size="sm" onClick={onAdd} disabled={busy} />}>
            {gates.length === 0 ? <p className="tgs-empty">No gates configured.</p> : (
                <div className="tgs-grid tgs-grid--wide">{gates.map((row, index) => (
                    <TargetCard key={index} id={`${cardPrefix}-${index}`} title={`Gate ${index + 1}`}
                        headlineLabel={row.direction === 'up' ? 'Climbs' : 'Drops'}
                        headline={isBlankValue(row.slabs_down) ? MISSING.target : `${plainNumber(row.slabs_down)} slab${Number(row.slabs_down) === 1 ? '' : 's'}`}
                        headlineMissing={isBlankValue(row.slabs_down)}>
                        {editing ? <FieldGrid>
                            <SelectField id={field(index, 'head')} label={`Gate ${index + 1} head`} value={row.head_slug} options={heads}
                                disabled={disabled} error={errors[field(index, 'head')]}
                                onChange={(value) => change(index, 'head', { head_slug: value })} />
                            <SelectField id={field(index, 'metric')} label={`Gate ${index + 1} metric`} value={row.gate_metric} options={GATE_METRICS}
                                disabled={disabled} error={errors[field(index, 'metric')]}
                                onChange={(value) => change(index, 'metric', { gate_metric: value })} />
                            <SelectField id={field(index, 'category')} label={`Gate ${index + 1} category`} value={row.gate_category || ''}
                                options={gateCategoryOptions(row.gate_category, staff)} disabled={disabled || row.gate_metric !== 'store_category_sale'}
                                error={errors[field(index, 'category')]}
                                onChange={(value) => change(index, 'category', { gate_category: value })} />
                            <SelectField id={field(index, 'direction')} label={`Gate ${index + 1} direction`} value={row.direction || 'down'} options={GATE_DIRECTIONS}
                                disabled={disabled} error={errors[field(index, 'direction')]}
                                onChange={(value) => change(index, 'direction', { direction: value })} />
                            <TextField id={field(index, 'threshold')} label="% threshold" aria-label={`Gate ${index + 1} % threshold`}
                                type="number" inputMode="decimal" step="any" value={row.threshold_pct} disabled={disabled}
                                placeholder={MISSING.target} error={errors[field(index, 'threshold')]}
                                onChange={(value) => change(index, 'threshold', { threshold_pct: value })} />
                            <TextField id={field(index, 'slabs')} label="Slabs to shift" aria-label={`Gate ${index + 1} slabs to shift`}
                                type="number" inputMode="numeric" step={1} min={1} value={row.slabs_down} disabled={disabled}
                                placeholder={MISSING.target} error={errors[field(index, 'slabs')]}
                                onChange={(value) => change(index, 'slabs', { slabs_down: value })} />
                            <div className="tgs-field-end"><Button label="Remove gate" aria-label={`Remove gate ${index + 1}`}
                                variant="ghost" size="sm" onClick={() => onRemove(index)} disabled={busy} /></div>
                        </FieldGrid> : <p className="tgs-sentence">{sentence(row)}</p>}
                    </TargetCard>
                ))}</div>
            )}
            <details className="rso-incentive-help"><summary>How gates shift slabs</summary><p className="tgs-note">
                <strong>Down</strong>: below the threshold, the selected head drops the chosen number of slabs.
                {' '}<strong>Up</strong>: at or above the threshold, it climbs that many slabs, capped at the top slab.
                {' '}When several rules apply, the largest Up and largest Down shifts are combined.
                {' '}A missing target has no effect. A head must reach a slab before it can climb.
                {staff ? ' These rules apply only to this staff class and month. Collection uses the showroom collection target.'
                    : ' In kitty periods mode the up/down shift applies to all periods together.'}
            </p></details>
        </Section>
    );
}
