/* RSO identity helpers — THE single source for how an RSO is parsed and
 * displayed (owner-locked standard):
 *   • UI renders an EMP-CODE CHIP + clean name — never "Name-259" strings.
 *   • ADMIN is the shared counter login present in every showroom. Its
 *     sales count in showroom/category totals, but it is NOT an RSO and
 *     must never appear in RSO lists, leaderboards or counts.
 */

/* Split a composite RSO label ("Km Goldi-259", "SAGAR/190", "X_12",
 * "Meena 268") into { name, empCode }. Mirrors the SQL-side parser:
 * trailing digits after a -, /, _ or space separator. Rows that already
 * carry emp_code should prefer it over parsing. */
export const parseRsoLabel = (raw) => {
    const label = String(raw || '').trim();
    const m = /^(.*?)[\s\-_/]+(\d{1,6})$/.exec(label);
    if (!m) return { name: label, empCode: null };
    const name = m[1].trim();
    return name ? { name, empCode: m[2] } : { name: label, empCode: null };
};

/* Normalised display fields for any RSO-ish row the APIs return. */
export const rsoDisplay = (row = {}) => {
    const parsed = parseRsoLabel(row.rso_name ?? row.name ?? '');
    return {
        name: parsed.name,
        empCode: row.emp_code ?? row.empCode ?? parsed.empCode ?? null,
    };
};

/* ADMIN counter login — same identity in every showroom. */
export const isAdminRso = (row = {}) => {
    const { name } = rsoDisplay(row);
    return name.trim().toUpperCase() === 'ADMIN';
};

/* Convenience: drop ADMIN from any RSO row array. */
export const withoutAdminRso = (rows) => (rows || []).filter((r) => !isAdminRso(r));
