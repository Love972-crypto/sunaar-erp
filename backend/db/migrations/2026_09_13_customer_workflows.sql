-- Approved 2026-09-13: durable CRM tasks, manual/provider call evidence and
-- append-only activity audit. Apply only to an explicitly authorized database.
BEGIN;

CREATE TABLE IF NOT EXISTS crm.customer_tasks (
    id BIGSERIAL PRIMARY KEY,
    customer_id BIGINT NOT NULL REFERENCES crm.customers(id) ON DELETE RESTRICT,
    workflow TEXT NOT NULL DEFAULT 'manual_follow_up',
    source_event_key TEXT,
    reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
    assigned_employee_id INTEGER REFERENCES hr.employees(id) ON DELETE RESTRICT,
    task_state TEXT NOT NULL DEFAULT 'open'
        CHECK (task_state IN ('open','assigned','in_progress','snoozed','completed','cancelled')),
    due_at TIMESTAMPTZ NOT NULL,
    business_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (workflow, source_event_key)
);
CREATE INDEX IF NOT EXISTS idx_customer_tasks_due ON crm.customer_tasks (due_at, id)
    WHERE task_state NOT IN ('completed','cancelled');
CREATE INDEX IF NOT EXISTS idx_customer_tasks_customer ON crm.customer_tasks (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_tasks_assignee ON crm.customer_tasks (assigned_employee_id, due_at);

CREATE TABLE IF NOT EXISTS crm.customer_calls (
    id BIGSERIAL PRIMARY KEY,
    task_id BIGINT NOT NULL REFERENCES crm.customer_tasks(id) ON DELETE RESTRICT,
    customer_id BIGINT NOT NULL REFERENCES crm.customers(id) ON DELETE RESTRICT,
    attempt_at TIMESTAMPTZ NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('outbound','inbound')),
    evidence_source TEXT NOT NULL DEFAULT 'manual' CHECK (evidence_source IN ('manual','provider')),
    business_outcome TEXT NOT NULL,
    remark TEXT,
    technical_state TEXT,
    provider_call_id TEXT,
    duration_seconds INTEGER CHECK (duration_seconds >= 0),
    actor_type TEXT NOT NULL,   -- actor CHECKs are (re)applied below
    actor_id INTEGER,
    actor_name TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (evidence_source <> 'manual' OR (technical_state IS NULL AND provider_call_id IS NULL AND duration_seconds IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_customer_calls_task ON crm.customer_calls (task_id, attempt_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_customer_calls_customer ON crm.customer_calls (customer_id, attempt_at DESC);

CREATE TABLE IF NOT EXISTS crm.customer_activity_events (
    id BIGSERIAL PRIMARY KEY,
    customer_id BIGINT NOT NULL REFERENCES crm.customers(id) ON DELETE RESTRICT,
    task_id BIGINT NOT NULL REFERENCES crm.customer_tasks(id) ON DELETE RESTRICT,
    call_id BIGINT REFERENCES crm.customer_calls(id) ON DELETE RESTRICT,
    event_type TEXT NOT NULL,
    actor_type TEXT NOT NULL,   -- actor CHECKs are (re)applied below
    actor_id INTEGER,
    actor_name TEXT,
    reason TEXT,
    before_state JSONB,
    after_state JSONB NOT NULL,
    request_key TEXT NOT NULL UNIQUE,
    request_fingerprint TEXT NOT NULL,
    result JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_customer_activity_task ON crm.customer_activity_events (task_id, created_at DESC, id DESC);
/* Actors. A person ('admin' or 'employee') is always recorded with an account
   id. A scheduled generator or reconciler has no session: it writes as
   actor_type 'system' with no account id and must name its job in actor_name.
   The first draft of this migration allowed only people and made actor_id
   NOT NULL, so each CHECK is dropped and re-added: a database holding either
   shape converges, and re-running is a no-op. Adding a CHECK validates existing
   rows without updating them, so the append-only triggers are unaffected. */
ALTER TABLE crm.customer_calls DROP CONSTRAINT IF EXISTS customer_calls_actor_type_check;
ALTER TABLE crm.customer_calls ADD CONSTRAINT customer_calls_actor_type_check
    CHECK (actor_type IN ('admin','employee','system'));
ALTER TABLE crm.customer_calls ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE crm.customer_calls DROP CONSTRAINT IF EXISTS customer_calls_actor_id_required;
ALTER TABLE crm.customer_calls ADD CONSTRAINT customer_calls_actor_id_required
    CHECK (actor_type = 'system' OR actor_id IS NOT NULL);
ALTER TABLE crm.customer_calls DROP CONSTRAINT IF EXISTS customer_calls_system_actor_named;
ALTER TABLE crm.customer_calls ADD CONSTRAINT customer_calls_system_actor_named
    CHECK (actor_type <> 'system' OR length(btrim(COALESCE(actor_name, ''))) > 0);

ALTER TABLE crm.customer_activity_events DROP CONSTRAINT IF EXISTS customer_activity_events_actor_type_check;
ALTER TABLE crm.customer_activity_events ADD CONSTRAINT customer_activity_events_actor_type_check
    CHECK (actor_type IN ('admin','employee','system'));
ALTER TABLE crm.customer_activity_events ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE crm.customer_activity_events DROP CONSTRAINT IF EXISTS customer_activity_events_actor_id_required;
ALTER TABLE crm.customer_activity_events ADD CONSTRAINT customer_activity_events_actor_id_required
    CHECK (actor_type = 'system' OR actor_id IS NOT NULL);
ALTER TABLE crm.customer_activity_events DROP CONSTRAINT IF EXISTS customer_activity_events_system_actor_named;
ALTER TABLE crm.customer_activity_events ADD CONSTRAINT customer_activity_events_system_actor_named
    CHECK (actor_type <> 'system' OR length(btrim(COALESCE(actor_name, ''))) > 0);

/* W5-01 (CRM-04, CRM-08, CRM-18): source references, work claims and
   structured call details. Every column is added with IF NOT EXISTS and every
   CHECK is dropped and re-added, so a database that ran an earlier draft
   converges and a re-run changes nothing. New columns are nullable or carry a
   constant default: adding them rewrites no row, and every existing task reads
   source_type 'manual'. Adding a CHECK validates rows without updating them, so
   the append-only triggers below are unaffected. No FK points at kitty or
   payments: those schemas are created later in migrate.js, and the service
   validates each reference against the customer instead. */

/* What a task is about. 'sale' = payments.v_bill_net.unique_bill_id linked to
   the customer; 'kitty_account' = kitty.scheme_customer_accounts
   .source_record_key of the customer; 'occasion' = the observed YYYY-MM-DD
   birthday or anniversary; 'inactivity' may carry a reference when a
   generator supplies one. A manual task has no reference. */
ALTER TABLE crm.customer_tasks ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE crm.customer_tasks ADD COLUMN IF NOT EXISTS source_ref TEXT;
ALTER TABLE crm.customer_tasks DROP CONSTRAINT IF EXISTS customer_tasks_source_type_check;
ALTER TABLE crm.customer_tasks ADD CONSTRAINT customer_tasks_source_type_check
    CHECK (source_type IN ('manual','sale','kitty_account','occasion','inactivity'));
ALTER TABLE crm.customer_tasks DROP CONSTRAINT IF EXISTS customer_tasks_source_ref_shape;
ALTER TABLE crm.customer_tasks ADD CONSTRAINT customer_tasks_source_ref_shape
    CHECK ((source_type = 'manual' AND source_ref IS NULL)
        OR (source_type IN ('sale','kitty_account') AND length(btrim(COALESCE(source_ref, ''))) BETWEEN 1 AND 250)
        OR (source_type = 'occasion' AND COALESCE(source_ref, '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
        OR (source_type = 'inactivity' AND (source_ref IS NULL OR length(btrim(source_ref)) BETWEEN 1 AND 250)));

/* Who is working a task right now. 'start' and a logged call claim it for 30
   minutes (the lease is enforced by the service against claimed_at); a
   different person inside the lease gets 409 unless a manager takes over,
   which appends a task_claim_takeover event. claimed_by_name is the session
   name at claim time, like actor_name on the audit rows. */
ALTER TABLE crm.customer_tasks ADD COLUMN IF NOT EXISTS claimed_by_type TEXT;
ALTER TABLE crm.customer_tasks ADD COLUMN IF NOT EXISTS claimed_by_id INTEGER;
ALTER TABLE crm.customer_tasks ADD COLUMN IF NOT EXISTS claimed_by_name TEXT;
ALTER TABLE crm.customer_tasks ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE crm.customer_tasks DROP CONSTRAINT IF EXISTS customer_tasks_claim_shape;
ALTER TABLE crm.customer_tasks ADD CONSTRAINT customer_tasks_claim_shape
    CHECK ((claimed_by_type IS NULL AND claimed_by_id IS NULL AND claimed_by_name IS NULL AND claimed_at IS NULL)
        OR (claimed_by_type IN ('admin','employee') AND claimed_by_id IS NOT NULL AND claimed_at IS NOT NULL));
/* Overlap checks and the "n other open" count read open tasks per customer. */
CREATE INDEX IF NOT EXISTS idx_customer_tasks_open_customer ON crm.customer_tasks (customer_id)
    WHERE task_state NOT IN ('completed','cancelled');

/* Call attempt details. attempt_at is when the call happened and created_at
   is when it was entered: owner decision OQ-15 lets a manual attempt be
   backdated by up to 24 hours and never dated later than entry. The service
   enforces the exact window; the CHECK is a backstop with a five-minute clock
   tolerance. disposition holds a code from the configurable disposition list
   (validated by the service, so extending the list needs no DDL). */
ALTER TABLE crm.customer_calls ADD COLUMN IF NOT EXISTS linked_bill_id TEXT;
ALTER TABLE crm.customer_calls ADD COLUMN IF NOT EXISTS linked_kitty_account_key TEXT;
ALTER TABLE crm.customer_calls ADD COLUMN IF NOT EXISTS disposition TEXT;
ALTER TABLE crm.customer_calls ADD COLUMN IF NOT EXISTS next_action TEXT;
ALTER TABLE crm.customer_calls DROP CONSTRAINT IF EXISTS customer_calls_next_action_check;
ALTER TABLE crm.customer_calls ADD CONSTRAINT customer_calls_next_action_check
    CHECK (next_action IS NULL OR next_action IN ('callback','showroom_visit','share_catalogue','no_further_action'));
ALTER TABLE crm.customer_calls DROP CONSTRAINT IF EXISTS customer_calls_disposition_code;
ALTER TABLE crm.customer_calls ADD CONSTRAINT customer_calls_disposition_code
    CHECK (disposition IS NULL OR disposition ~ '^[a-z][a-z0-9_]{1,63}$');
ALTER TABLE crm.customer_calls DROP CONSTRAINT IF EXISTS customer_calls_manual_attempt_window;
ALTER TABLE crm.customer_calls ADD CONSTRAINT customer_calls_manual_attempt_window
    CHECK (evidence_source <> 'manual'
        OR (attempt_at <= created_at + INTERVAL '5 minutes'
            AND attempt_at >= created_at - INTERVAL '24 hours 5 minutes'));

/* W11-02 (CRM-16; owner decision OQ-15, batch 6): celebration calls are
   recorded in this same call/task history, with no new table. Each
   celebration day of a customer gets one crm.customer_tasks row with
   workflow 'occasion', source_type 'occasion', source_ref the observed day
   and source_event_key 'occasion:<branch_id>:<cust_id>:<YYYY-MM-DD>' (the
   UNIQUE (workflow, source_event_key) above makes it one row per day). Every
   call on the Celebrations register appends a crm.customer_calls row and an
   activity event under that task; crm.celebrations keeps only the current
   status, the celebrated flag and the photo, so RSO/SM/FM scoring reads
   exactly what it read before. No DDL is needed for it.

   Call dispositions (OQ-15): the owner's standard list lives in the service;
   an admin's additions are data in crm.system_flags (flag
   'crm_call_dispositions'), never an enum, so extending the list needs no
   DDL. customer_calls_disposition_code above only checks the code shape. */

/* W11-02 (CRM-14; owner decision OQ-15, batch 6): the scheme call status is
   split into the call result (connected / no answer / busy / switched off /
   wrong number) and the customer outcome. call_status stays, unchanged, as
   the register status every existing reader, filter and report uses:
     call result  customer outcome   call_status
     (none)       (none)             pending        (reset, no call)
     (none)       paid_resolved      paid_resolved  (paid at the counter)
     connected    payment_promised   payment_promised
     connected    follow_up          follow_up
     connected    paid_resolved      paid_resolved
     connected    refused            refused
     connected    do_not_contact     refused        (customer asked to stop)
     no_answer / busy / wrong_number  (none)  the same code
     switched_off (none)             no_answer
   Rows written before the split are backfilled once from call_status with
   status_split_source 'legacy_status'; their call_status is not touched, so
   the migration preserves every old value. The service writes 'recorded'.
   Guarded: crm.scheme_call_events comes from crm-schema.sql, which
   migrate.js applies before this file; a fixture without it skips the
   block. Re-running changes nothing. */
DO $scheme_split$
BEGIN
    IF to_regclass('crm.scheme_call_events') IS NULL THEN
        RAISE NOTICE 'crm.scheme_call_events is absent; the scheme call status split was skipped.';
        RETURN;
    END IF;
    ALTER TABLE crm.scheme_call_events ADD COLUMN IF NOT EXISTS call_result TEXT;
    ALTER TABLE crm.scheme_call_events ADD COLUMN IF NOT EXISTS customer_outcome TEXT;
    ALTER TABLE crm.scheme_call_events ADD COLUMN IF NOT EXISTS status_split_source TEXT;

    UPDATE crm.scheme_call_events
       SET call_result = CASE call_status
               WHEN 'payment_promised' THEN 'connected' WHEN 'follow_up' THEN 'connected'
               WHEN 'refused' THEN 'connected' WHEN 'no_answer' THEN 'no_answer'
               WHEN 'busy' THEN 'busy' WHEN 'wrong_number' THEN 'wrong_number' END,
           customer_outcome = CASE call_status
               WHEN 'payment_promised' THEN 'payment_promised' WHEN 'follow_up' THEN 'follow_up'
               WHEN 'refused' THEN 'refused' WHEN 'paid_resolved' THEN 'paid_resolved' END,
           status_split_source = 'legacy_status'
     WHERE status_split_source IS NULL;

    ALTER TABLE crm.scheme_call_events DROP CONSTRAINT IF EXISTS scheme_call_events_call_result_check;
    ALTER TABLE crm.scheme_call_events ADD CONSTRAINT scheme_call_events_call_result_check
        CHECK (call_result IS NULL OR call_result IN ('connected','no_answer','busy','switched_off','wrong_number'));
    ALTER TABLE crm.scheme_call_events DROP CONSTRAINT IF EXISTS scheme_call_events_customer_outcome_check;
    ALTER TABLE crm.scheme_call_events ADD CONSTRAINT scheme_call_events_customer_outcome_check
        CHECK (customer_outcome IS NULL
            OR customer_outcome IN ('payment_promised','follow_up','paid_resolved','refused','do_not_contact'));
    ALTER TABLE crm.scheme_call_events DROP CONSTRAINT IF EXISTS scheme_call_events_split_source_check;
    ALTER TABLE crm.scheme_call_events ADD CONSTRAINT scheme_call_events_split_source_check
        CHECK (status_split_source IS NULL OR status_split_source IN ('recorded','legacy_status'));
    /* A split row always agrees with the register status (table above). A row
       an older service wrote without the split keeps status_split_source NULL
       and is read through the same mapping. */
    ALTER TABLE crm.scheme_call_events DROP CONSTRAINT IF EXISTS scheme_call_events_split_matches_status;
    ALTER TABLE crm.scheme_call_events ADD CONSTRAINT scheme_call_events_split_matches_status
        CHECK (status_split_source IS NULL
            OR (call_result IS NULL AND customer_outcome IS NULL AND call_status = 'pending')
            OR (call_result IS NULL AND customer_outcome = 'paid_resolved' AND call_status = 'paid_resolved')
            OR (call_result = 'connected' AND customer_outcome IN ('payment_promised','follow_up','paid_resolved','refused')
                AND call_status = customer_outcome)
            OR (call_result = 'connected' AND customer_outcome = 'do_not_contact' AND call_status = 'refused')
            OR (call_result IN ('no_answer','busy','wrong_number') AND customer_outcome IS NULL AND call_status = call_result)
            OR (call_result = 'switched_off' AND customer_outcome IS NULL AND call_status = 'no_answer'));

    COMMENT ON COLUMN crm.scheme_call_events.call_result IS
        'W11-02: what happened on the line (connected, no_answer, busy, switched_off, wrong_number); NULL when no call was made (a counter payment or a reset).';
    COMMENT ON COLUMN crm.scheme_call_events.customer_outcome IS
        'W11-02: what the customer decided on a connected call, or paid_resolved without a call; NULL when the call did not reach the customer.';
    COMMENT ON COLUMN crm.scheme_call_events.status_split_source IS
        'recorded = entered with the split; legacy_status = backfilled once from call_status; NULL = written by a service without the split.';
END
$scheme_split$;

COMMENT ON TABLE crm.customer_calls IS 'Append-only attempts. Manual logging never asserts connected state, duration or provider evidence.';
COMMENT ON TABLE crm.customer_activity_events IS 'Append-only actor audit and request idempotency. No edit/delete route; corrections append new events.';

CREATE OR REPLACE FUNCTION crm.reject_customer_history_mutation()
RETURNS trigger LANGUAGE plpgsql AS $history$
BEGIN
    RAISE EXCEPTION 'Customer call and activity history is append-only.' USING ERRCODE = '55000';
END;
$history$;
DROP TRIGGER IF EXISTS customer_calls_append_only ON crm.customer_calls;
CREATE TRIGGER customer_calls_append_only BEFORE UPDATE OR DELETE ON crm.customer_calls
    FOR EACH ROW EXECUTE FUNCTION crm.reject_customer_history_mutation();
DROP TRIGGER IF EXISTS customer_activity_append_only ON crm.customer_activity_events;
CREATE TRIGGER customer_activity_append_only BEFORE UPDATE OR DELETE ON crm.customer_activity_events
    FOR EACH ROW EXECUTE FUNCTION crm.reject_customer_history_mutation();

/* W11-02 review: an occasion task is the history of one celebration day, not
   open work. celebrations.service.js writes it 'completed' on every
   celebration write, because the Celebrations register holds the live status
   and the month lock freezes the day afterwards, so nothing would ever close
   an active one. An earlier build of W11-02 wrote 'open' (pending) or
   'in_progress' (no answer); every active-task reader (overlap check, Customer
   directory callbacks, Customer 360 open and overdue) then counted it as an
   open follow-up for ever. This closes any such task once, keeping its first
   completion time if it had one, and appends a system activity event with
   the before and after state under a deterministic request key. A re-run
   finds none and changes nothing. */
WITH stale AS (
    SELECT t.id, t.task_state, t.version
      FROM crm.customer_tasks t
     WHERE t.workflow = 'occasion' AND t.task_state NOT IN ('completed','cancelled')
), closed AS (
    UPDATE crm.customer_tasks t
       SET task_state = 'completed', completed_at = COALESCE(t.completed_at, NOW()),
           version = t.version + 1, updated_at = NOW()
      FROM stale s
     WHERE t.id = s.id
    RETURNING t.id, t.customer_id, t.task_state, t.assigned_employee_id, t.due_at, t.version,
              t.claimed_by_type, t.claimed_by_id, t.claimed_by_name, t.claimed_at,
              s.task_state AS before_task_state, s.version AS before_version
), snapshots AS (
    SELECT c.id, c.customer_id, c.version,
           jsonb_build_object('id', c.id, 'customer_id', c.customer_id, 'task_state', c.before_task_state,
               'assigned_employee_id', c.assigned_employee_id, 'due_at', c.due_at, 'version', c.before_version,
               'claimed_by_type', c.claimed_by_type, 'claimed_by_id', c.claimed_by_id,
               'claimed_by_name', c.claimed_by_name, 'claimed_at', c.claimed_at) AS before_state,
           jsonb_build_object('id', c.id, 'customer_id', c.customer_id, 'task_state', c.task_state,
               'assigned_employee_id', c.assigned_employee_id, 'due_at', c.due_at, 'version', c.version,
               'claimed_by_type', c.claimed_by_type, 'claimed_by_id', c.claimed_by_id,
               'claimed_by_name', c.claimed_by_name, 'claimed_at', c.claimed_at) AS after_state
      FROM closed c
)
INSERT INTO crm.customer_activity_events
    (customer_id, task_id, call_id, event_type, actor_type, actor_id, actor_name, reason,
     before_state, after_state, request_key, request_fingerprint, result)
SELECT s.customer_id, s.id, NULL, 'occasion_task_closed', 'system', NULL, 'w11-02.occasion-close',
       'An occasion task keeps a celebration day''s call history; the Celebrations register holds its status.',
       s.before_state, s.after_state,
       'system:w11-02.occasion-close:occasion_task_closed:' || s.id::text || ':' || s.version::text,
       md5('w11-02.occasion-close:' || s.id::text || ':' || s.version::text),
       jsonb_build_object('task', s.after_state, 'callId', NULL)
  FROM snapshots s
ON CONFLICT (request_key) DO NOTHING;

COMMIT;
