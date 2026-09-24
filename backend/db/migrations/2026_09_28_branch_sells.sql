-- Branch sells flag — warehouses stay on the roster, leave selling screens.
--
-- A warehouse is a branch, so target lists that read every active row asked
-- it for a target. "Never sold" cannot be the test: a new showroom has no
-- sales either and still needs a target. sells is an explicit fact about
-- the branch. KHO is set false here; any other warehouse is marked by a
-- person on the branch form or the row toggle (Day 7).
--
-- The column only. core.v_active_branches is replaced by
-- 2026_08_19_branch_roster.sql, which stays last and selects sells.
-- Replacing the view here would run before opened_on exists on a new
-- database, and a later roster run that omitted sells would die with
-- "cannot drop columns from view".
-- Idempotent — safe to re-run.

ALTER TABLE core.branches
    ADD COLUMN IF NOT EXISTS sells BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN core.branches.sells IS
    'TRUE when the branch sells (showroom). FALSE for a warehouse. Selling '
    'lists (targets, achievement, home showroom performance, sales expected '
    'sets) filter sells = TRUE. Stock and organisation still include the row.';

UPDATE core.branches SET sells = FALSE WHERE UPPER(code) = 'KHO' AND sells IS DISTINCT FROM FALSE;
