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
