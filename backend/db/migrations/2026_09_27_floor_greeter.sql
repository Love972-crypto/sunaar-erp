-- Live showroom gate. Does not replace crm.walkin_visits or
-- customer_reference.referrals.
--
-- crm.floor_roster     who is present on a showroom day
-- crm.floor_rotation   who last received a walking (survives midnight)
-- crm.floor_visits     the handoff and its outcome
-- crm.floor_gate_notes a customer who asked for an absent RSO and left

-- KEEP IN STEP with schema.sql's employees_role_check: this file re-runs on
-- every deploy, and a list missing a role in use fails it ('other_staff',
-- owner 1-Oct-2026).
ALTER TABLE hr.employees DROP CONSTRAINT IF EXISTS employees_role_check;
ALTER TABLE hr.employees
    ADD CONSTRAINT employees_role_check
    CHECK (role IN ('branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'inventory', 'other_staff'));

CREATE TABLE IF NOT EXISTS crm.floor_roster (
    branch_id   INTEGER     NOT NULL REFERENCES core.branches(id),
    roster_date DATE        NOT NULL,
    employee_id INTEGER     NOT NULL REFERENCES hr.employees(id),
    present     BOOLEAN     NOT NULL,
    marked_by   INTEGER     NOT NULL,
    marked_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (branch_id, roster_date, employee_id)
);

CREATE TABLE IF NOT EXISTS crm.floor_rotation (
    branch_id         INTEGER PRIMARY KEY REFERENCES core.branches(id),
    last_employee_id  INTEGER,
    last_full_name    TEXT,
    last_emp_code     TEXT,
    last_visit_id     BIGINT,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS crm.floor_visits (
    id                    BIGSERIAL PRIMARY KEY,
    branch_id             INTEGER     NOT NULL REFERENCES core.branches(id),
    visit_date            DATE        NOT NULL,
    token_no              INTEGER     NOT NULL,
    status                TEXT        NOT NULL,
    visit_kind            TEXT        NOT NULL,
    requested_employee_id INTEGER,
    assigned_employee_id  INTEGER,
    consent_to_switch     BOOLEAN     NOT NULL DEFAULT FALSE,
    counts_as_walking     BOOLEAN     NOT NULL DEFAULT FALSE,
    customer_name         TEXT,
    customer_mobile       TEXT,
    purchased             BOOLEAN,
    kitty_enrolled        BOOLEAN,
    source                TEXT,
    source_detail         TEXT,
    close_reason          TEXT,
    closed_by             INTEGER,
    closed_by_name        TEXT,
    closed_at             TIMESTAMPTZ,
    opened_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by            INTEGER     NOT NULL,
    send_back_from_id     INTEGER,
    skipped_employee_id   INTEGER,
    empty_form            BOOLEAN     NOT NULL DEFAULT TRUE,
    CONSTRAINT floor_visits_status_check CHECK (status IN ('waiting_gate', 'attending', 'waiting_personal', 'closed', 'void')),
    CONSTRAINT floor_visits_kind_check CHECK (visit_kind IN ('walking', 'personal'))
);

CREATE INDEX IF NOT EXISTS idx_floor_visits_open
    ON crm.floor_visits (branch_id, status)
    WHERE status IN ('waiting_gate', 'attending', 'waiting_personal');

-- One RSO, one customer being attended, including across showrooms.
-- Each showroom locks only its own pointer, so two gates can otherwise
-- both assign the same RSO before either commit is visible.
CREATE UNIQUE INDEX IF NOT EXISTS uq_floor_visits_one_attending
    ON crm.floor_visits (assigned_employee_id)
    WHERE status = 'attending' AND assigned_employee_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_floor_visits_day
    ON crm.floor_visits (branch_id, visit_date, id);

CREATE TABLE IF NOT EXISTS crm.floor_gate_notes (
    id                    BIGSERIAL PRIMARY KEY,
    branch_id             INTEGER     NOT NULL REFERENCES core.branches(id),
    note_date             DATE        NOT NULL,
    customer_name         TEXT        NOT NULL,
    customer_mobile       TEXT        NOT NULL,
    requested_employee_id INTEGER     NOT NULL REFERENCES hr.employees(id),
    recorded_by           INTEGER     NOT NULL,
    recorded_by_name      TEXT        NOT NULL,
    recorded_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_floor_gate_notes_day
    ON crm.floor_gate_notes (branch_id, note_date, id);
