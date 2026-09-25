/* What a payout row shows on its face - the Actual / Final / Incentive
   columns - before it is opened.

   PAY-01 (owner decision 25-Sep-2026): when the scorecard could not be READ
   (the engine sends scoring_unavailable with total null), every amount column
   reads "—", never the pre-scoring ₹ (base_incentive). The Cursor redesign
   printed it under "Actual", where it read like an earned amount. Instead the
   row carries a note that the scorecard could not be read and the payout is
   on hold. The pre-scoring figure stays where it is explained as NOT payable:
   the expanded row and the page alert.

   Otherwise the columns are unchanged: Actual is the pre-scoring ₹, Final and
   Incentive the scored payable. A missing figure is never ₹0. */
const known = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));

/* The page's own rupee format (whole rupees, en-IN); unknown is "—". */
export const payoutRs = (n) => (known(n) ? `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '—');

export const PAYOUT_ON_HOLD_NOTE = 'Scorecard could not be read · payout on hold';

export const scorecardUnreadable = (row) => Boolean(row?.scoring_unavailable || row?.scoring?.unavailable);

export const payoutRowFace = (row) => {
    if (scorecardUnreadable(row)) return { actual: '—', final: '—', incentive: '—', note: PAYOUT_ON_HOLD_NOTE };
    return {
        actual: known(row?.base_incentive) ? payoutRs(row.base_incentive) : 'No data',
        final: known(row?.total) ? payoutRs(row.total) : row?.scoring?.skipped ? 'Not scored' : 'No data',
        incentive: payoutRs(row?.total),
        note: null,
    };
};
