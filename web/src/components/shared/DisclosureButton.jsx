import { forwardRef } from 'react';

/* Shared disclosure head (U095): a real <button type="button"> that opens and
 * closes a region. Children render directly inside the button, with no label
 * wrapper, so a CSS-grid head keeps its grid items as direct children.
 *
 * expanded -> aria-expanded. Left undefined (or null), aria-expanded is not
 *             rendered at all: a head with nothing to disclose, such as the
 *             ledger anomalies card with no issues, is then a plain button.
 * controls -> aria-controls, the id of the region it toggles.
 *
 * The page's own class (className) sets layout and look; .app-disclosure in
 * shared.css only resets the native button and adds the focus ring. */
export const DisclosureButton = forwardRef(({
    expanded,
    controls,
    disabled = false,
    className = '',
    children,
    ...rest
}, forwardedRef) => (
    <button
        {...rest}
        ref={forwardedRef}
        type="button"
        className={['app-disclosure', className].filter(Boolean).join(' ')}
        aria-expanded={expanded === undefined || expanded === null ? undefined : Boolean(expanded)}
        aria-controls={controls || undefined}
        disabled={disabled}
    >
        {children}
    </button>
));

DisclosureButton.displayName = 'DisclosureButton';

export default DisclosureButton;
