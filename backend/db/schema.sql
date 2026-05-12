-- ════════════════════════════════════════════════════════════════════════
--   Sunaar The Jeweller ERP   |   PostgreSQL Schema (v2)
-- ════════════════════════════════════════════════════════════════════════
--   v2 design (user request):
--     • admins      table → super_admin, admin           (no emp_code, no branch)
--     • employees   table → branch_manager, manager, user (REQUIRES emp_code + branch)
--   Login is 100% DB-driven across both tables — no hardcoded fallbacks
--   anywhere in the application code.
-- ════════════════════════════════════════════════════════════════════════

-- ─── Drop v1 tables (dev) ────────────────────────────────────────────────
-- The previous single-table `users` schema is destroyed here.  Re-run
-- `npm run seed` after migrate to repopulate.
DROP TABLE IF EXISTS login_audit     CASCADE;
DROP TABLE IF EXISTS password_resets CASCADE;
DROP TABLE IF EXISTS users           CASCADE;
DROP TABLE IF EXISTS roles           CASCADE;

-- ─── Branches ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS branches (
    id         SERIAL PRIMARY KEY,
    code       VARCHAR(20)  UNIQUE NOT NULL,
    name       VARCHAR(120) NOT NULL,
    city       VARCHAR(80),
    is_active  BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

INSERT INTO branches (code, name, city) VALUES
    ('HO',  'Head Office',      'Mumbai'),
    ('BR1', 'Andheri Showroom', 'Mumbai'),
    ('BR2', 'Bandra Showroom',  'Mumbai')
ON CONFLICT (code) DO NOTHING;

-- ─── ADMINS  (super_admin, admin) ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS admins (
    id            SERIAL PRIMARY KEY,
    full_name     VARCHAR(120) NOT NULL,
    email         VARCHAR(180) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role          VARCHAR(20)  NOT NULL
                  CHECK (role IN ('super_admin', 'admin')),
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
    last_login_at TIMESTAMPTZ,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admins_email_lc ON admins (LOWER(email));

-- ─── EMPLOYEES  (branch_manager, manager, user) ─────────────────────────
CREATE TABLE IF NOT EXISTS employees (
    id            SERIAL PRIMARY KEY,
    emp_code      VARCHAR(40)  UNIQUE NOT NULL,
    full_name     VARCHAR(120) NOT NULL,
    email         VARCHAR(180) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role          VARCHAR(20)  NOT NULL
                  CHECK (role IN ('branch_manager', 'manager', 'user')),
    branch_id     INTEGER      NOT NULL REFERENCES branches(id),
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
    last_login_at TIMESTAMPTZ,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_employees_email_lc    ON employees (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_employees_emp_code_uc ON employees (UPPER(emp_code));
CREATE INDEX IF NOT EXISTS idx_employees_branch      ON employees (branch_id);

-- ─── Password-reset OTPs (cross-table) ──────────────────────────────────
--   Tracks which table the account lives in so we can route the reset back.
CREATE TABLE IF NOT EXISTS password_resets (
    id           SERIAL PRIMARY KEY,
    account_type VARCHAR(10)  NOT NULL CHECK (account_type IN ('admin', 'employee')),
    account_id   INTEGER      NOT NULL,
    otp_hash     VARCHAR(255) NOT NULL,
    attempts     SMALLINT     NOT NULL DEFAULT 0,
    consumed_at  TIMESTAMPTZ,
    expires_at   TIMESTAMPTZ  NOT NULL,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pwd_resets_active
    ON password_resets (account_type, account_id, consumed_at, expires_at);

-- ─── Login audit (cross-table) ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS login_audit (
    id           BIGSERIAL PRIMARY KEY,
    account_type VARCHAR(10),
    account_id   INTEGER,
    identifier   VARCHAR(180) NOT NULL,    -- email OR emp_code attempted
    success      BOOLEAN      NOT NULL,
    ip           VARCHAR(64),
    user_agent   VARCHAR(255),
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_login_audit_id_time
    ON login_audit (LOWER(identifier), created_at DESC);
