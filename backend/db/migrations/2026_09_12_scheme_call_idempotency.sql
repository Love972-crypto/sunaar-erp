/* ─────────────────────────────────────────────────────────────────────
   Replay guard for the scheme/kitty calling register.

   ADDITIVE ONLY. Adds one nullable column and one partial unique index to
   crm.scheme_call_events. Drops nothing, rewrites no existing row, and every
   row already in the table stays valid (the column is NULL for all of them).
   Idempotent, so it is safe on every deploy.

   Why
   ---
   crm.scheme_call_events is append-only and "latest event wins", so a
   double-submitted call created TWO events and silently flipped the task's
   visible state. appendCall now runs in one transaction with the task row
   locked, which closes the lost-update and month-boundary races — but a replay
   is a different problem: the second request is legitimate-looking and arrives
   with its own connection. Only a stored key can tell the two apart.

   The column is nullable on purpose. Every historical row predates the guard,
   and an older client that sends no key must keep working; the partial index
   simply does not constrain those rows. A client that DOES send a key gets
   exactly-once behaviour per task.

   Scope note: crm.call_events (generic calling) already has this guard as
   UNIQUE (customer_key, idempotency_key). This brings the scheme register to
   the same standard rather than inventing a second convention.
   ───────────────────────────────────────────────────────────────────── */

ALTER TABLE crm.scheme_call_events
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

/* Scoped to the task, not the customer: a scheme call is always recorded
   against one monthly task row, and that is the unit a retry repeats.
   Partial, so the pre-guard rows (and any key-less client) are unaffected. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_scheme_events_idempotent
    ON crm.scheme_call_events (task_id, idempotency_key)
 WHERE idempotency_key IS NOT NULL;

COMMENT ON COLUMN crm.scheme_call_events.idempotency_key IS
    'Client-supplied replay guard, unique per task when present. NULL for rows written before the guard existed and for clients that send no key.';
