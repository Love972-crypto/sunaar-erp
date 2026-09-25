/* BRANCH_NOT_TRADING — what a "not trading yet" refusal means, in words staff
 * can act on.
 *
 * The server (orderCapacity.service.js) refuses with code BRANCH_NOT_TRADING
 * and the sentence "This branch is registered but has not started trading."
 * whenever the showroom's roster `active_since` is empty or still ahead.
 * `active_since` is the admin-set opening date (core.branches.opened_on) or,
 * when that is empty, the showroom's first sale, stock or collection record
 * (core.v_active_branches). So the refusal has exactly two causes:
 *   - the showroom has no opening date and no trading record at all, or
 *   - its opening date is still in the future.
 * Neither is fixed by retrying, and staff cannot fix either themselves: the
 * opening date is set by head office. The copy below says that, and callers
 * offer no "Try again" for it. */

export const BRANCH_NOT_TRADING = 'BRANCH_NOT_TRADING';

/** The server's refusal code on an axios error, or null. Only the response
 *  body's own `code` counts — axios's err.code ('ERR_BAD_REQUEST') is not a
 *  business code. */
export const apiErrorCode = (error) => {
    const code = error?.response?.data?.code;
    return typeof code === 'string' && code ? code : null;
};

export const isBranchNotTrading = (error) => apiErrorCode(error) === BRANCH_NOT_TRADING;

export const BRANCH_NOT_TRADING_TITLE = 'This showroom has not started trading';

/** One sentence per cause, then what to do. `what` names the thing that is
 *  unavailable ("Receipts for this order"). */
export const branchNotTradingHelp = (what) => `${what} cannot be shown until this order’s showroom starts trading. `
    + 'Either its opening date is not set and no sale, stock or collection record has arrived for it yet, or its opening date is still ahead. '
    + 'If the showroom is already open, ask head office to set its opening date. Trying again will not change this until then.';

export const BRANCH_NO_OPENING_DATE_ACTION = 'Ask head office to set this showroom’s opening date. Ordering opens on its first trading day.';

/** The notice a failed section load shows. A not-trading refusal is a state,
 *  not a fault: it reads as information with the way forward and offers no
 *  retry. Anything else stays a danger notice with its own message and a
 *  retry. Pure, so the choice is unit-tested (test/branch-trading.test.mjs). */
export const loadFailureNotice = ({ notTrading, message, title, what }) => (notTrading
    ? { tone: 'info', title: BRANCH_NOT_TRADING_TITLE, body: branchNotTradingHelp(what), retry: false }
    : { tone: 'danger', title, body: message, retry: true });
