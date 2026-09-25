/* One-line tile labels on a phone (owner decision 25-Sep-2026, "UI bahut hi
 * achha ho": on a phone no tile or field label wraps to two lines or looks
 * cramped). A half-width phone tile holds about 17 capitals at 360px.
 *
 * phoneLabel(full, short) is what a Stat's `label` takes. With no short form
 * (a wide screen, or nothing to shorten) it is `full`, unchanged. Otherwise
 * the short form is what shows, and the full label stays: it is the hover
 * title, and a screen reader reads it.
 *
 * When the short form is part of the full label ("Month to date" in "MTD ·
 * Month to date", "Today" in "Today · My sales") the rest of the full label is
 * only visually hidden around it, so the label's text is still the full label.
 * An abbreviation ("New a/c · FTD") is hidden from a screen reader and the
 * full label follows it, visually hidden, after a space inside the hidden box:
 * the label's text (copy, find in page) reads "New a/c · FTD New accounts ·
 * FTD", never run together, and the tile is no wider. The hidden text is an
 * inline box that keeps its spaces (not the absolutely placed .sr-only), so it
 * never adds a line to the label or a line break to its text. */

const VISUALLY_HIDDEN = {
    display: 'inline-block',
    width: 1,
    height: 1,
    margin: -1,
    padding: 0,
    border: 0,
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'pre',
    verticalAlign: 'top',
};

const hidden = (text) => (text ? <span style={VISUALLY_HIDDEN}>{text}</span> : null);

export const phoneLabel = (full, short) => {
    if (!short || typeof full !== 'string' || short === full) return full;
    const at = full.indexOf(short);
    return (
        <span title={full} data-phone-label="">
            {at >= 0 ? (
                <>
                    {hidden(full.slice(0, at))}
                    {short}
                    {hidden(full.slice(at + short.length))}
                </>
            ) : (
                <>
                    <span aria-hidden="true">{short}</span>
                    {hidden(` ${full}`)}
                </>
            )}
        </span>
    );
};
