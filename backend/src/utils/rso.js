/* ───────────────────────────────────────────────────────────────────────
   Canonical RSO emp-code parser — ONE rule, used everywhere (targets, kitty,
   collections, crm) so an RSO's identity is identical across every page.

   Owner rule: an RSO's performance is tracked by EMP CODE (they change
   showrooms, so name/branch can't be the key). The emp code = the run of
   digits in the rsoname — robust to ANY separator OR none:
     "AARZOO-153" "AARZOO 153" "AARZOO,153" "AARZOO153" "AARZOO$153"  → 153
     "153-AARZOO" (reverse order)                                     → 153
     "007-NEHA"   (leading zeros normalised)                          → 7
     "AARZOO"     (no digits)                                         → null (untrackable)
   Trailing digits win (the common "NAME-CODE" convention); if there are none,
   a leading digit run is used (reverse "CODE-NAME"). Number() drops leading
   zeros so "007" and "7" are the same person.
   ─────────────────────────────────────────────────────────────────── */

/** Parse "<name><sep?><emp>" or "<emp><sep?><name>" → { name, emp_code }. */
export const parseRso = (raw) => {
    if (raw == null) return { name: null, emp_code: null };
    const s = String(raw).trim();
    if (!s) return { name: null, emp_code: null };

    // 1) trailing digit run = emp code (any separator, or none)
    let m = s.match(/^(.*?)(\d+)\s*$/);
    if (m && m[2]) {
        const name = m[1].replace(/[^0-9A-Za-z]+$/, '').trim();   // strip trailing separator/punct
        return { name: name || null, emp_code: Number(m[2]) };
    }
    // 2) reverse order: leading digit run, then the name
    m = s.match(/^(\d+)(.*)$/);
    if (m && m[1]) {
        const name = m[2].replace(/^[^0-9A-Za-z]+/, '').trim();
        return { name: name || null, emp_code: Number(m[1]) };
    }
    // 3) no digits → just a name (e.g. "ADMIN") → untrackable
    return { name: s, emp_code: null };
};

/** Stable identity 'E:<code>' from an rsoname, or null when it has no emp code. */
export const rsoKeyOf = (raw) => {
    const { emp_code } = parseRso(raw);
    return emp_code != null ? `E:${emp_code}` : null;
};

/** 'E:<code>' from an employee's emp_code column (first digit run, normalised). */
export const empCodeKey = (code) => {
    const m = String(code ?? '').match(/\d+/);
    return m ? `E:${Number(m[0])}` : null;
};

/** Numeric emp code from an employee's emp_code column — the SAME first-digit-run
 *  rule as empCodeKey, as a positive safe integer so it can be compared with the
 *  INTEGER rso_emp_code columns (crm.customers, crm.scheme_call_tasks, …):
 *    '09' → 9   'E42' → 42   'SJ0123' → 123   158 → 158
 *    'ABC' / '' / '0' / an unsafe digit run → null (matches no RSO). */
export const empCodeNumber = (code) => {
    const m = String(code ?? '').match(/\d+/);
    if (!m) return null;
    const n = Number(m[0]);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** Canonical RSO number for a signed-in user (req.user.emp_code), or null.
 *  Every RSO-scoped workspace (customer follow-ups, scheme calling,
 *  celebrations) uses this, so one employee sees the same customers in each. */
export const rsoEmpNumber = (user) => empCodeNumber(user?.emp_code);

/** A numeric sales code identifies a customer owner only when exactly one
 * active RSO with that code works in the customer's showroom. Explicit task
 * assignments use the employee primary key separately. This subquery depends
 * only on the current employee, so PostgreSQL can compute the branches once. */
export function ownsRsoCodeInShowroomSql(user, branchColumn) {
    if (!/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/.test(branchColumn)) throw new Error('Expected a qualified showroom column');
    const id = Number(user?.sub ?? user?.id);
    const code = rsoEmpNumber(user);
    if (user?.role !== 'user' || user.account_type !== 'employee' || !Number.isSafeInteger(id) || id < 1 || code === null) return 'FALSE';
    return `${branchColumn} IN (
        SELECT member.branch_id FROM hr.employees e
        CROSS JOIN LATERAL (SELECT DISTINCT unnest(array_append(e.branch_ids,e.branch_id)) AS branch_id) member
        WHERE e.is_active IS TRUE AND e.role='user'
          AND ltrim(substring(e.emp_code FROM '[0-9]+'),'0')='${code}'
        GROUP BY member.branch_id HAVING count(*)=1 AND min(e.id)=${id}
    )`;
}
