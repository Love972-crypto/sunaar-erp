/* ─────────────────────────────────────────────────────────────────────
   General CRM calling persistence — crm schema only.

   PROPOSAL / ADDITIVE ONLY.
   • Creates four NEW tables. Drops nothing, rebuilds nothing, rewrites no
     existing row, and does not touch crm.scheme_call_tasks,
     crm.scheme_call_events, crm.celebrations or any source pipeline table.
   • Fully idempotent (CREATE TABLE / INDEX IF NOT EXISTS), so it is safe to
     re-run on every deploy.
   • Schema-qualified throughout. No business table is created in public.

   Why these tables exist
   ----------------------
   backend/src/services/customerCallPolicy.js already DERIVES calling
   opportunities and backend/src/services/customerCallDisposition.js already
   VALIDATES a call-save command, but neither may touch storage. Today the only
   persisted calling registers are the kitty/scheme lifecycle
   (crm.scheme_call_tasks + crm.scheme_call_events) and the birthday/anniversary
   register (crm.celebrations). A generic reason — purchase thank-you, shopping
   inactivity, customer-requested callback, a manager-created reason — has
   nowhere to be saved, so the queue can only ever be advisory.

   Identity rule
   -------------
   A customer is (branch_id, customer_id). customer_key is the canonical
   "<branch_id>/<customer_id>" string and is CHECK-constrained to agree with its
   own columns, so no phone/name/account merge can occur through this schema.

   Concurrency contract consumed by customerCallDisposition.js
   -----------------------------------------------------------
   crm.call_tasks.version is an optimistic lock. The writer compares every
   selected task's version AND status inside the same transaction as the event
   append, then bumps version. crm.call_events.(customer_key, idempotency_key)
   is the replay guard: a duplicate submit collides instead of writing twice.
   `reason_id` in the API is the text form of crm.call_tasks.id — one reason
   instance is exactly one task row, which is what the validator enforces
   ("each reason snapshot must identify a separate task row").
   ───────────────────────────────────────────────────────────────────── */

/* ── crm.call_tasks — one open work item per (customer, reason, source) ── */
CREATE TABLE IF NOT EXISTS crm.call_tasks (
    id                    BIGSERIAL   PRIMARY KEY,
    /* customerCallOpportunityKey() from customerCallPolicy.js. Dedupe identity:
       re-deriving the same opportunity must never create a second row. */
    opportunity_key       TEXT        NOT NULL,
    customer_key          TEXT        NOT NULL,
    branch_id             INTEGER     NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    customer_id           TEXT        NOT NULL,
    reason_code           TEXT        NOT NULL CHECK (reason_code IN (
                              'purchase_thank_you', 'new_kitty_thank_you', 'draw_reminder',
                              'occasion', 'shopping_inactivity', 'kitty_collection',
                              'maturity', 'callback', 'customer_requested_callback',
                              'contact_stopped_followup', 'general')),
    reason_label          TEXT,
    /* Provenance of the opportunity. Never a claim of a financial amount. */
    source_kind           TEXT,
    source_key            TEXT,
    event_date            DATE,
    due_date              DATE        NOT NULL,
    window_end            DATE,
    priority              SMALLINT    NOT NULL DEFAULT 5 CHECK (priority BETWEEN 1 AND 9),
    /* Human-readable context only (invoice no, scheme account no, band …).
       Amounts here are display echoes of a verified source, never receipts. */
    context               JSONB       NOT NULL DEFAULT '{}'::jsonb,
    status                TEXT        NOT NULL DEFAULT 'open'
                                      CHECK (status IN ('open', 'follow_up_scheduled', 'completed', 'suppressed')),
    version               INTEGER     NOT NULL DEFAULT 0 CHECK (version >= 0),
    callback_at           TIMESTAMPTZ,
    assigned_rso_name     TEXT,
    assigned_rso_emp_code INTEGER,
    created_by_id         INTEGER,
    created_by_name       TEXT,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    /* Identity cannot drift from its own showroom/customer parts. */
    CONSTRAINT call_tasks_customer_key_shape
        CHECK (customer_key = branch_id::text || '/' || customer_id),
    CONSTRAINT call_tasks_window_order
        CHECK (window_end IS NULL OR event_date IS NULL OR window_end >= event_date),
    CONSTRAINT call_tasks_opportunity_key_unique UNIQUE (opportunity_key)
);

CREATE INDEX IF NOT EXISTS idx_crm_call_tasks_queue
    ON crm.call_tasks (status, due_date, branch_id, priority);
CREATE INDEX IF NOT EXISTS idx_crm_call_tasks_customer
    ON crm.call_tasks (branch_id, customer_id, due_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_crm_call_tasks_owner
    ON crm.call_tasks (assigned_rso_emp_code, status, due_date);
CREATE INDEX IF NOT EXISTS idx_crm_call_tasks_reason
    ON crm.call_tasks (reason_code, status, due_date);

COMMENT ON TABLE crm.call_tasks IS
    'Generic CRM calling work items. Scheme/kitty lifecycle calls stay in crm.scheme_call_tasks and occasion wishes stay in crm.celebrations; this table never duplicates them. version is an optimistic lock compared inside the save transaction.';

/* ── crm.call_events — append-only conversation log ────────────────────── */
CREATE TABLE IF NOT EXISTS crm.call_events (
    id                 BIGSERIAL   PRIMARY KEY,
    task_id            BIGINT      NOT NULL REFERENCES crm.call_tasks(id) ON DELETE RESTRICT,
    customer_key       TEXT        NOT NULL,
    branch_id          INTEGER     NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    /* Replay guard. A retried save collides here instead of double-writing. */
    idempotency_key    TEXT        NOT NULL,
    outcome            TEXT        NOT NULL CHECK (outcome IN (
                           'connected', 'no_answer', 'busy', 'wrong_number', 'declined', 'contact_stopped')),
    /* Stored, not inferred at read time: no-answer/busy are never a contact. */
    successful_contact BOOLEAN     NOT NULL,
    target_status      TEXT        NOT NULL CHECK (target_status IN (
                           'open', 'follow_up_scheduled', 'completed', 'suppressed')),
    remark             TEXT,
    callback_at        TIMESTAMPTZ,
    /* Operator-reported intent. NOT a receipt, payment, or collected amount.
       Exact decimal is preserved; the app must never total these as money in. */
    promise_amount     NUMERIC(18,2) CHECK (promise_amount IS NULL OR promise_amount > 0),
    promise_date       DATE,
    promise_basis      TEXT        CHECK (promise_basis IS NULL OR promise_basis = 'operator_promise'),
    visit_intent       TEXT,
    service_note       TEXT,
    /* Every task row this one conversation closed, primary task included. */
    covered_task_ids   BIGINT[]    NOT NULL CHECK (cardinality(covered_task_ids) BETWEEN 1 AND 100),
    /* Authenticated server user only; never an actor id supplied by a client. */
    actor_id           INTEGER     NOT NULL,
    actor_name         TEXT,
    actor_role         TEXT        NOT NULL,
    occurred_at        TIMESTAMPTZ NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT call_events_promise_complete
        CHECK ((promise_amount IS NULL) = (promise_date IS NULL)
               AND (promise_amount IS NULL) = (promise_basis IS NULL)),
    CONSTRAINT call_events_contact_matches_outcome
        CHECK (successful_contact = (outcome = 'connected')),
    CONSTRAINT call_events_idempotent UNIQUE (customer_key, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_crm_call_events_latest
    ON crm.call_events (task_id, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_crm_call_events_customer
    ON crm.call_events (customer_key, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_crm_call_events_covered
    ON crm.call_events USING GIN (covered_task_ids);

COMMENT ON TABLE crm.call_events IS
    'Append-only general-calling attempts. Never updated or deleted; task state is a projection of the latest event. promise_amount is an operator promise, never a receipt.';

/* ── crm.contact_preferences — per-customer suppression ────────────────── */
CREATE TABLE IF NOT EXISTS crm.contact_preferences (
    customer_key     TEXT        PRIMARY KEY,
    branch_id        INTEGER     NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    customer_id      TEXT        NOT NULL,
    do_not_call      BOOLEAN     NOT NULL DEFAULT FALSE,
    wrong_number     BOOLEAN     NOT NULL DEFAULT FALSE,
    contact_stopped  BOOLEAN     NOT NULL DEFAULT FALSE,
    suppress_until   DATE,
    cooldown_until   DATE,
    /* Reason codes this customer must not be queued for. */
    disabled_reasons TEXT[]      NOT NULL DEFAULT '{}',
    note             TEXT,
    updated_by_id    INTEGER,
    updated_by_name  TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT contact_preferences_customer_key_shape
        CHECK (customer_key = branch_id::text || '/' || customer_id)
);

CREATE INDEX IF NOT EXISTS idx_crm_contact_preferences_branch
    ON crm.contact_preferences (branch_id, customer_id);

COMMENT ON TABLE crm.contact_preferences IS
    'Per-customer do-not-call / wrong-number / cooldown state, keyed by showroom + customer ID. Read by the calling policy before any opportunity is offered.';

/* ── crm.call_rules — manager-configurable reason enablement ───────────── */
CREATE TABLE IF NOT EXISTS crm.call_rules (
    id             BIGSERIAL   PRIMARY KEY,
    reason_code    TEXT        NOT NULL,
    /* NULL = every showroom. NULLS NOT DISTINCT needs PG 15+; server is 17.9. */
    branch_id      INTEGER     REFERENCES core.branches(id) ON DELETE RESTRICT,
    is_enabled     BOOLEAN     NOT NULL DEFAULT TRUE,
    /* No automatic queue is generated for source records before this date.
       Historical imported bills therefore never flood the thank-you queue. */
    rollout_date   DATE,
    label          TEXT,
    priority       SMALLINT    CHECK (priority IS NULL OR priority BETWEEN 1 AND 9),
    config         JSONB       NOT NULL DEFAULT '{}'::jsonb,
    created_by_id  INTEGER,
    created_by_name TEXT,
    updated_by_id  INTEGER,
    updated_by_name TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT call_rules_scope UNIQUE NULLS NOT DISTINCT (reason_code, branch_id)
);

CREATE INDEX IF NOT EXISTS idx_crm_call_rules_reason
    ON crm.call_rules (reason_code, is_enabled);

COMMENT ON TABLE crm.call_rules IS
    'Per-reason, optionally per-showroom calling configuration. rollout_date gates automatic queue generation so historical source records are never auto-queued.';
