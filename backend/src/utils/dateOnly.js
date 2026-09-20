/** node-postgres parses DATE as a Date at local midnight. Preserve its calendar
 * components; UTC serialization can move an India date to the previous day.
 * This helper is for date-only database fields, never timestamp instants.
 */
export const dateOnly = (value) => {
    if (value == null || value === '') return null;
    if (value instanceof Date) return Number.isFinite(value.getTime())
        ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}` : null;
    return String(value).slice(0, 10);
};
