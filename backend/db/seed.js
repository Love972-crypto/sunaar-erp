import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { pool } from '../src/config/db.js';

// ─── Admins (super_admin, admin) ──────────────────────────────────────
//   No emp_code, no branch.  Login by email.
const ADMIN_SEED = [
    {
        full_name: 'Vipin Panchal',
        email:     'admin@anvatrix.org',
        password:  '***REDACTED***',
        role:      'super_admin',
    },
    {
        full_name: 'Admin Demo',
        email:     'admin@sunaar.com',
        password:  '***REDACTED***',
        role:      'admin',
    },
];

// ─── Employees (branch_manager, manager, user) ────────────────────────
//   Each has emp_code + branch (REQUIRED).  Login by email OR emp_code.
const EMPLOYEE_SEED = [
    {
        emp_code:  'EMP001',
        full_name: 'Rohan Sharma',
        email:     'branch@sunaar.com',
        password:  '***REDACTED***',
        role:      'branch_manager',
        branch:    'BR1',
    },
    {
        emp_code:  'EMP002',
        full_name: 'Anita Verma',
        email:     'manager@sunaar.com',
        password:  '***REDACTED***',
        role:      'manager',
        branch:    'BR1',
    },
    {
        emp_code:  'EMP003',
        full_name: 'Kabir Singh',
        email:     'user@sunaar.com',
        password:  '***REDACTED***',
        role:      'user',
        branch:    'BR2',
    },
];

const seedAdmins = async () => {
    console.log('→ Seeding admins ...');
    for (const a of ADMIN_SEED) {
        const hash = await bcrypt.hash(a.password, 12);
        await pool.query(
            `INSERT INTO admins (full_name, email, password_hash, role)
             VALUES ($1, LOWER($2), $3, $4)
             ON CONFLICT (email) DO UPDATE
                SET full_name     = EXCLUDED.full_name,
                    password_hash = EXCLUDED.password_hash,
                    role          = EXCLUDED.role,
                    updated_at    = NOW();`,
            [a.full_name, a.email, hash, a.role]
        );
        console.log(`  ✓ admin  ${a.email.padEnd(28)} ${a.role.padEnd(14)} pwd: ${a.password}`);
    }
};

const seedEmployees = async () => {
    console.log('→ Seeding employees ...');
    for (const e of EMPLOYEE_SEED) {
        const branch = await pool.query('SELECT id FROM branches WHERE code = $1', [e.branch]);
        if (!branch.rowCount) {
            console.warn(`  • branch ${e.branch} missing — run migrate first`);
            continue;
        }
        const hash = await bcrypt.hash(e.password, 12);
        await pool.query(
            `INSERT INTO employees (emp_code, full_name, email, password_hash, role, branch_id)
             VALUES (UPPER($1), $2, LOWER($3), $4, $5, $6)
             ON CONFLICT (email) DO UPDATE
                SET emp_code      = EXCLUDED.emp_code,
                    full_name     = EXCLUDED.full_name,
                    password_hash = EXCLUDED.password_hash,
                    role          = EXCLUDED.role,
                    branch_id     = EXCLUDED.branch_id,
                    updated_at    = NOW();`,
            [e.emp_code, e.full_name, e.email, hash, e.role, branch.rows[0].id]
        );
        console.log(`  ✓ emp    ${e.emp_code.padEnd(8)} ${e.email.padEnd(28)} ${e.role.padEnd(14)} branch: ${e.branch}  pwd: ${e.password}`);
    }
};

const seed = async () => {
    await seedAdmins();
    await seedEmployees();
    await pool.end();
    console.log('\n✓ Seed complete. All accounts live in PostgreSQL — no hardcoded fallbacks anywhere in code.');
};

seed().catch((err) => {
    console.error('✗ Seed failed:', err.message);
    process.exit(1);
});
