import { useLayoutEffect, useRef, useState } from 'react';
import { AppFilterBar, AppInput } from '../../components/shared/index.js';
import { prettyMonth } from '../../utils/numberFormat.js';

/* OWNER DECISION, 20-Sep-2026 (OWNER_DECISIONS_2026-09-14.md, thirteenth
   batch, ref CLEANUP-R4-G3-FU7): this control STAYS exactly as U225 built
   it on all eight target pages — no revert to a plain inline 44px Month
   field, no behaviour change. The reviewer's revert option is closed; a
   later sweep must not re-raise it. web/test/helpers/targetMonthFilter.mjs
   and its callers (target-editors.browser.mjs, rso-incentive.browser.mjs)
   stay as they are for the same reason. */

/* The Month control of every target page, inside the shared AppFilterBar
   (U225; the W6-06 plan line "Filters in AppFilterBar").

   At 768px and wider AppFilterBar keeps the field inline in the page toolbar,
   and a pick is handed straight to onChange, exactly as before. Below 768px
   the toolbar shows a "Month · <month>" button instead and the field opens in
   the phone filter drawer. There a pick is only a draft: Apply hands it to
   onChange, while Close, Escape or the backdrop drop it.

   onChange is the page's own month change. On an editor that goes through
   requestLeave(), so a page with unsaved changes still asks before it
   discards them, whichever place the month was picked in: the drawer's Apply
   never changes the month by itself. */
export function TargetMonthFilter({ month, max, disabled = false, onChange }) {
    const [draft, setDraft] = useState(null);
    const apply = () => {
        const next = draft;
        setDraft(null);
        if (next !== null && next !== month) onChange(next);
    };
    return (
        <AppFilterBar className="tgx-month-filter" mobileTitle={`Month · ${prettyMonth(month)}`}
            applyLabel="Apply month" onApply={apply}>
            <MonthField value={month} draft={draft} max={max} disabled={disabled}
                onPick={onChange} onDraft={setDraft} onDrawerClosed={() => setDraft(null)} />
        </AppFilterBar>
    );
}

/* AppFilterBar renders its children twice: inline in the toolbar, and inside
   the phone drawer while that is open. Each copy checks where it is mounted;
   the drawer copy edits the draft and drops it when the drawer closes. */
function MonthField({ value, draft, onPick, onDraft, onDrawerClosed, ...rest }) {
    const inputRef = useRef(null);
    const [inDrawer, setInDrawer] = useState(false);
    const drawerClosed = useRef(onDrawerClosed);
    drawerClosed.current = onDrawerClosed;
    useLayoutEffect(() => {
        if (!inputRef.current?.closest('.app-filter-drawer')) return undefined;
        setInDrawer(true);
        return () => drawerClosed.current();
    }, []);
    return (
        <AppInput ref={inputRef} label="Month" type="month" {...rest}
            value={inDrawer ? (draft ?? value) : value}
            onChange={(next) => (inDrawer ? onDraft(next) : onPick(next))} />
    );
}

export default TargetMonthFilter;
