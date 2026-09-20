-- Session revocation (W1-01). Columns only; no new table.
--
-- Access tokens live for JWT_EXPIRES_IN (7 days) and carry the account's
-- session_version as the `sv` claim. resolveSession rejects a token whose sv
-- no longer matches this column, so bumping it signs the account out on every
-- device: POST /api/auth/logout, a password reset and an administrator's
-- password change all do.
--
-- Apply BEFORE deploying the auth code that reads the column: every account
-- lookup selects it, so the new code fails every sign-in and every
-- authenticated request against a database without it.
--
-- Tokens issued before this deploy have no sv claim and are read as 0, the
-- default below, so existing sessions stay valid until that account signs out
-- or its password changes. ADD COLUMN with a constant default does not rewrite
-- the table. Re-running is a no-op.
ALTER TABLE identity.admins  ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hr.employees     ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE vendors.accounts ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;
