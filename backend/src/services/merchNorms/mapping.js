/* Code / ID mapping for stock tags.  Pure functions, no I/O.
 *
 * A stock field reads "NAME-CODE" (e.g. "DROP-DE"). Only the CODE after the last
 * "-" is used: CODE → SP master row → ID. Names are never matched; the name
 * shown is the master's name for that ID (the stock text can be an old name).
 *
 * The one text join is the category: the stock carries the Category Group as a
 * name only (no code, no id), so that name is looked up in the SP's own
 * Category Group master to get the group ID.
 */

const FIELDS = ['product', 'gender', 'mfg', 'design'];
const norm = (v) => String(v ?? '').trim().toUpperCase();

/** The code after the last "-" ("BABY BANGLE-VB   " → "VB"); '' when there is none. */
export const codeOf = (text) => /-\s*([A-Z0-9]+)\s*$/.exec(norm(text))?.[1] ?? '';

/** Master lists → lookups by CODE and by ID. Stops on a duplicate code. */
export const indexMasters = (masters) => {
    const index = {};
    for (const field of FIELDS) {
        const byCode = new Map(), byId = new Map();
        for (const row of masters[field]) {
            const code = norm(row.code);
            if (!code) throw new Error(`${field} master row id ${row.id} has no code`);
            if (byCode.has(code)) throw new Error(`${field} master: code ${code} is on two rows (id ${byCode.get(code).id} and ${row.id})`);
            const entry = { id: String(row.id), code, name: String(row.name).trim(), active: !!row.active };
            byCode.set(code, entry);
            byId.set(entry.id, entry);
        }
        index[field] = { byCode, byId };
    }
    const groupByName = new Map(), groupById = new Map();
    for (const row of masters.group) {
        const entry = { id: String(row.id), name: String(row.name).trim(), active: !!row.active };
        groupByName.set(norm(entry.name), entry);
        groupById.set(entry.id, entry);
    }
    index.group = { byName: groupByName, byId: groupById };
    return index;
};

/** Checks every alias code against the master and returns the alias maps. */
export const loadAliases = (raw, index) => {
    const need = (field, code, where) => {
        const hit = index[field].byCode.get(norm(code));
        if (!hit) throw new Error(`aliases.json ${where}: ${field} code "${code}" is not in the SP master`);
        return hit.code;
    };
    const pairs = (obj, field, toField, where) => new Map(Object.entries(obj ?? {}).map(([from, to]) =>
        [need(field, from, where), need(toField, to, where)]));
    return {
        product: pairs(raw.product, 'product', 'product', 'product'),
        design: pairs(raw.design, 'design', 'design', 'design'),
        genderByProduct: pairs(raw.genderByProduct, 'product', 'gender', 'genderByProduct'),
        /* One stock row (product + MFG + design, after the joins above) counted as another MFG and/or design. */
        rows: (raw.rows ?? []).map((r, i) => {
            const where = `rows[${i}]`;
            const to = r.to ?? {};
            if (!to.mfg && !to.design) throw new Error(`aliases.json ${where}: "to" needs mfg or design`);
            return {
                product: need('product', r.product, where), mfg: need('mfg', r.mfg, where), design: need('design', r.design, where),
                to: { mfg: to.mfg ? need('mfg', to.mfg, where) : null, design: to.design ? need('design', to.design, where) : null },
            };
        }),
    };
};

/** Category Group ID for a stock "Categary" text, from the SP's group master. */
export const groupIdOf = (categoryText, index) => index.group.byName.get(norm(categoryText))?.id ?? null;

/**
 * Resolves one tag's four fields.
 *   status 'hidden'  — a field has no code yet: the tag is not shown anywhere.
 *   status 'unknown' — a code is not in the SP master.
 *   status 'ok'      — all four codes are master rows.
 * `src` are the master rows for the tag's own codes, `eff` the rows after aliases.
 */
export const resolveTag = (tag, index, aliases) => {
    const codes = Object.fromEntries(FIELDS.map((f) => [f, codeOf(tag[f])]));
    const missing = FIELDS.filter((f) => !codes[f]);
    if (missing.length) return { status: 'hidden', codes, missing };

    const src = Object.fromEntries(FIELDS.map((f) => [f, index[f].byCode.get(codes[f]) ?? null]));
    const unknown = FIELDS.filter((f) => !src[f]);

    const notes = [];
    const eff = { ...src };
    if (src.product) {
        const to = aliases.product.get(src.product.code);
        if (to) { eff.product = index.product.byCode.get(to); notes.push(`product ${src.product.code} → ${to}`); }
        const g = aliases.genderByProduct.get(src.product.code);
        if (g && src.gender?.code !== g) { eff.gender = index.gender.byCode.get(g); notes.push(`gender ${codes.gender} → ${g} (product ${src.product.code})`); }
    }
    if (src.design) {
        const to = aliases.design.get(src.design.code);
        if (to) { eff.design = index.design.byCode.get(to); notes.push(`design ${src.design.code} → ${to}`); }
    }
    if (eff.product && eff.mfg && eff.design) {
        const hit = (aliases.rows ?? []).find((r) => r.product === eff.product.code && r.mfg === eff.mfg.code && r.design === eff.design.code);
        if (hit) {
            if (hit.to.mfg) eff.mfg = index.mfg.byCode.get(hit.to.mfg);
            if (hit.to.design) eff.design = index.design.byCode.get(hit.to.design);
            notes.push(`row ${hit.product}/${hit.mfg}/${hit.design} → ${hit.to.mfg ?? hit.mfg}/${hit.to.design ?? hit.design}`);
        }
    }
    const inactive = FIELDS.filter((f) => src[f] && !src[f].active);
    return { status: unknown.length ? 'unknown' : 'ok', codes, src, eff, unknown, inactive, notes };
};

/** "pId/gId/mId/dId" of the effective rows (null while a code is unknown). */
export const idKey = (eff) => (FIELDS.every((f) => eff[f]) ? FIELDS.map((f) => eff[f].id).join('/') : null);

/** The Excel tree (rows of "NAME-CODE" per field) as a set of ID keys. */
export const excelIdKeys = (tree, index, aliases) => {
    const keys = new Set(), unknown = [];
    for (const row of tree) {
        const r = resolveTag(row, index, aliases);
        const key = r.status === 'ok' ? idKey(r.eff) : null;
        if (key) keys.add(key); else unknown.push(FIELDS.map((f) => row[f]).join(' / '));
    }
    return { keys, unknown };
};

/** Display text for a master row: "NAME-CODE". */
export const label = (row) => (row ? `${row.name}-${row.code}` : '—');
/** Audit text for a master row: "id · CODE · NAME". */
export const idLabel = (row) => (row ? `${row.id} · ${row.code} · ${row.name}` : '—');
