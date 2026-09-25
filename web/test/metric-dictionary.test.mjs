/* Metric dictionary coverage (W4-07, DASH-17 / DASH-18).
 *
 * Reads docs/implementation/metric-dictionary.md and the dashboard sources as
 * text; nothing is imported or executed, so no database or browser is needed.
 *
 * - Every table with a Key column is one metric per row, with all 14 columns.
 * - The metric keys the spec names exist, and FTD is present with a status
 *   that matches whether a dashboard shows it.
 * - Every `path:line#anchor` citation resolves: the file exists, the line is
 *   inside it and the anchor is in the file. METRIC_DICTIONARY_STRICT_LINES=1
 *   also requires the anchor within two lines of the cited line.
 * - Every KPI label, table column, card field, head / category label and XLSX
 *   export column found in the Main and Sales dashboards, ShowroomTargetTable,
 *   DashboardParts (the head strip, Kitty, category grid and FTD parts, U161)
 *   and showroomsByRangeExportXlsx (its Report info sheet included: the fixed
 *   rows in backend/src/utils/exportMeta.js and the export's own asOf,
 *   filter and coverage rows) appears in some row's Consumers cell.
 * - docs/target-vs-achievement.md keeps its historical formulas with
 *   superseded markers, and MASTER_TRACKER links the dictionary.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (relative) => readFileSync(path.join(ROOT, relative), 'utf8');

const DICTIONARY = 'docs/implementation/metric-dictionary.md';
const TARGET_DOC = 'docs/target-vs-achievement.md';
const TRACKER = 'docs/implementation/MASTER_TRACKER.md';
const EXPORT_SERVICE = 'backend/src/services/salesInsights.service.js';
const EXPORT_META = 'backend/src/utils/exportMeta.js';
const DASHBOARD_SOURCES = [
    'web/src/pages/Dashboard.jsx',
    'web/src/pages/sales/SalesDashboard.jsx',
    'web/src/pages/sales/SalesShowroomRangeSection.jsx',
    'web/src/components/sales/ShowroomTargetTable.jsx',
    'web/src/components/sales/DashboardParts.jsx',
];

const COLUMNS = ['Key', 'Metric', 'Status', 'Meaning', 'Formula and citation', 'Source', 'Grain',
    'Statuses and returns', 'Date field', 'Timezone', 'Attribution', 'Units', 'Missing-data display', 'Consumers'];
const STATUSES = new Set(['Displayed', 'Export only', 'API only', 'Not displayed', 'Planned']);

/* The metrics GAP_PLAN W4-07 and its integration notes name. */
const REQUIRED_KEYS = [
    'total_sales', 'diamond', 'antique_pjws', 'gold_plain', 'others', 'unclassified', 'category_share',
    'kitty_gross_new', 'kitty_new_accounts', 'kitty_pre_matured', 'kitty_net', 'kitty_collection', 'kitty_redeemed_into_bills',
    'today', 'current_mtd', 'selected_period', 'lm_comparable', 'ly_comparable', 'ftd', 'target_month_window',
    'bills', 'source_lines', 'average_ticket', 'network_share', 'share_of_selection',
    'target_absolute', 'target_ratio', 'target_tier', 'head_achievement', 'overall_achievement', 'target_coverage',
    'shortfall', 'run_rate', 'rso_target', 'rso_achievement',
    'gross_sale_value', 'return_value', 'return_lines', 'return_ratio', 'tax_and_discount', 'old_gold_received',
    'freshness', 'request_refresh_window', 'showroom_coverage', 'showroom_selection', 'scope_label',
    'eligible_bill', 'inactivity_bucket', 'mis_cohort', 'customer_average_bill_value',
    'stock_value', 'stock_pieces', 'dead_stock', 'stock_avg_age', 'norm_allowance',
];

/* Dashboard slugs and the dictionary row each one is defined by. */
const SLUG_KEYS = {
    sale: 'total_sales', diamond: 'diamond', antique: 'antique_pjws', kitty: 'kitty_gross_new',
    'gold-plain': 'gold_plain', gold_plain: 'gold_plain', 'diamond-jewellery': 'diamond', pjws: 'antique_pjws', others: 'others',
};

/* `{}` stands for any interpolated value, so a label such as
   `Current MTD · IST${ownSalesSuffix}` matches the row alias `Current MTD · IST`. */
const normalizeLabel = (label) => label.replace(/[‘’]/g, "'").replace(/\{\}/g, ' ')
    .replace(/\s+/g, ' ').trim().replace(/^[·\s]+|[·\s]+$/g, '').toLowerCase();
/* A label made only of interpolations and separators has no text to define. */
const hasText = (label) => /\p{L}/u.test(label.replace(/\{\}/g, ''));

/* ─── Markdown tables ──────────────────────────────────────────────────── */

const splitRow = (line) => {
    const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    const cells = [];
    let cell = '';
    for (let index = 0; index < body.length; index += 1) {
        if (body[index] === '\\' && body[index + 1] === '|') { cell += '|'; index += 1; continue; }
        if (body[index] === '|') { cells.push(cell.trim()); cell = ''; continue; }
        cell += body[index];
    }
    cells.push(cell.trim());
    return cells;
};

export function parseDictionary(markdown) {
    const lines = markdown.split(/\r?\n/);
    const rows = [];
    let section = '';
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        if (line.startsWith('## ')) section = line.slice(3).trim();
        if (!/^\|\s*Key\s*\|/.test(line)) continue;
        const header = splitRow(line);
        index += 2; // header + separator
        for (; index < lines.length && lines[index].trim().startsWith('|'); index += 1) {
            const cells = splitRow(lines[index]);
            rows.push({ line: index + 1, section, header, cells,
                field: Object.fromEntries(header.map((name, column) => [name, cells[column] ?? ''])) });
        }
        index -= 1;
    }
    return rows;
}

const CITATION = /`([A-Za-z0-9_./-]+\.(?:js|mjs|jsx|sql|md)):(\d+)(?:#([^`\s]+))?`/g;
const citationsIn = (text) => [...text.matchAll(CITATION)].map(([, file, line, anchor]) => ({ file, line: Number(line), anchor }));
const codeSpans = (text) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]);

/* ─── Source label extraction ──────────────────────────────────────────── */

const CLOSE = { '(': ')', '[': ']', '{': '}' };

function skipString(source, start) {
    const quote = source[start];
    let index = start + 1;
    while (index < source.length) {
        if (source[index] === '\\') { index += 2; continue; }
        if (quote === '`' && source[index] === '$' && source[index + 1] === '{') { index = skipBalanced(source, index + 1); continue; }
        if (source[index] === quote) return index + 1;
        index += 1;
    }
    return index;
}

function skipBalanced(source, start) {
    let depth = 0;
    let index = start;
    while (index < source.length) {
        const char = source[index];
        if (char === '"' || char === "'" || char === '`') { index = skipString(source, index); continue; }
        if (CLOSE[char]) depth += 1;
        else if (char === ')' || char === ']' || char === '}') {
            depth -= 1;
            if (depth === 0) return index + 1;
        }
        index += 1;
    }
    return index;
}

/* Known template interpolations in export headers; anything else reads {}. */
const TEMPLATE_VALUES = {
    'CATEGORY_LABELS.pjws': 'Antique / PJWS',
    targetMonth: '{month}',
    'CAT_LABEL[category.slug] || category.slug': '{category}',
};

function literalValue(source, start) {
    const quote = source[start];
    const end = skipString(source, start);
    if (quote !== '`') return { text: source.slice(start + 1, end - 1).replace(/\\(.)/g, '$1'), end };
    let text = '';
    for (let index = start + 1; index < end - 1;) {
        if (source[index] === '$' && source[index + 1] === '{') {
            const close = skipBalanced(source, index + 1);
            const inner = source.slice(index + 2, close - 1).trim();
            text += TEMPLATE_VALUES[inner] ?? '{}';
            index = close;
            continue;
        }
        if (source[index] === '\\') { text += source[index + 1]; index += 2; continue; }
        text += source[index];
        index += 1;
    }
    return { text, end };
}

/** String literals of an expression, skipping operands of === / !== comparisons. */
export function literalsIn(expression) {
    const found = [];
    for (let index = 0; index < expression.length;) {
        const char = expression[index];
        if (char !== '"' && char !== "'" && char !== '`') { index += 1; continue; }
        const { text, end } = literalValue(expression, index);
        const before = expression.slice(0, index).trimEnd();
        const after = expression.slice(end).trimStart();
        if (!/[!=]==?$/.test(before) && !/^[!=]==?/.test(after)) found.push(text);
        index = end;
    }
    return found;
}

function readValue(source, start) {
    let index = start;
    while (index < source.length) {
        const char = source[index];
        if (char === '"' || char === "'" || char === '`') { index = skipString(source, index); continue; }
        if (CLOSE[char]) { index = skipBalanced(source, index); continue; }
        if (char === ',' || char === '}' || char === ')' || char === ']') break;
        index += 1;
    }
    return source.slice(start, index);
}

function enclosingObjectStart(source, position) {
    let depth = 0;
    for (let index = position - 1; index >= 0; index -= 1) {
        if (source[index] === '}') depth += 1;
        else if (source[index] === '{') {
            if (depth === 0) return index;
            depth -= 1;
        }
    }
    return -1;
}

/** KpiCard / Stat `label` attributes and the labels of their `deltas`.
 *  EXTRACTOR EXTENDED (24-Sep-2026): the Cursor rebuild (724b0c0) moved the
 *  dashboards onto the Anvatrix layer, where a KPI tile is <Stat label=…>
 *  rather than <KpiCard label=…>. Both are read, so the coverage guarantee is
 *  the same one as before, not a narrower one. */
function kpiLabels(source) {
    const labels = [];
    for (const match of source.matchAll(/<(?:KpiCard|Stat)\b/g)) {
        let index = match.index + match[0].length;
        while (index < source.length && !(source[index] === '/' && source[index + 1] === '>') && source[index] !== '>') {
            const char = source[index];
            if (char === '"' || char === "'" || char === '`') { index = skipString(source, index); continue; }
            if (char === '{') { index = skipBalanced(source, index); continue; }
            index += 1;
        }
        const element = source.slice(match.index, index);
        const label = /\blabel=/.exec(element);
        if (label) {
            const valueStart = label.index + label[0].length;
            const value = element[valueStart] === '{'
                ? element.slice(valueStart + 1, skipBalanced(element, valueStart) - 1)
                : element.slice(valueStart, skipString(element, valueStart));
            labels.push(...literalsIn(value));
        }
        const deltas = /\bdeltas=\{/.exec(element);
        if (deltas) {
            const open = deltas.index + deltas[0].length - 1;
            const body = element.slice(open, skipBalanced(element, open));
            for (const item of body.matchAll(/\blabel\s*:/g)) labels.push(...literalsIn(readValue(body, item.index + item[0].length)));
        }
    }
    return labels;
}

/** `label:` / `header:` of objects that also carry `key:` or `slug:` (columns, card fields, heads, categories). */
function objectLabels(source) {
    const labels = [];
    for (const match of source.matchAll(/(?<![\w$.-])(label|header)\s*:/g)) {
        const start = enclosingObjectStart(source, match.index);
        if (start < 0 || !/(?<![\w$.-])(key|slug)\s*:/.test(source.slice(start, match.index))) continue;
        labels.push(...literalsIn(readValue(source, match.index + match[0].length)));
    }
    return labels;
}

/** Anvatrix RecordList facts, `{ k: 'Bills', v: … }` — the card-field labels
 *  of the rebuilt dashboards (they replaced AppDataTable columns). */
function factLabels(source) {
    const labels = [];
    for (const match of source.matchAll(/(?<![\w$.-])k\s*:/g)) {
        const start = enclosingObjectStart(source, match.index);
        if (start < 0 || !/(?<![\w$.-])v\s*:/.test(source.slice(start, skipBalanced(source, start)))) continue;
        labels.push(...literalsIn(readValue(source, match.index + match[0].length)));
    }
    return labels;
}

const columnHeaders = (source) => [...source.matchAll(/role="columnheader"[^>]*>([^<{]+)</g)].map((match) => match[1].trim());

export function dashboardLabels(source) {
    return [...kpiLabels(source), ...objectLabels(source), ...factLabels(source), ...columnHeaders(source)].filter(hasText);
}

/** First string of each `[label, value]` element of an array literal; spreads
 *  and non-array elements are skipped. */
function pairLabels(arrayText) {
    const labels = [];
    for (let index = 1; index < arrayText.length - 1;) {
        const char = arrayText[index];
        if (char === '[') {
            const close = skipBalanced(arrayText, index);
            const element = arrayText.slice(index + 1, close - 1).trimStart();
            if (/^['"`]/.test(element)) labels.push(literalValue(element, 0).text);
            index = close;
            continue;
        }
        if (char === '"' || char === "'" || char === '`') { index = skipString(arrayText, index); continue; }
        if (CLOSE[char]) { index = skipBalanced(arrayText, index); continue; }
        index += 1;
    }
    return labels;
}

/** Row labels of the Report info sheet an export opens with (SEC-19): the
 *  fixed rows reportInfoRows writes (exportMeta.js), then the asOf, filters
 *  ('Filter: ' + label), coverage and details pairs the export passes to
 *  appendReportInfoSheet. A key passed as a plain value gets reportInfoRows'
 *  default label ('Data as of', 'Coverage'). */
export function reportInfoLabels(exportBody, exportMetaSource) {
    const start = exportMetaSource.indexOf('export const reportInfoRows');
    assert.ok(start >= 0, 'reportInfoRows is missing from exportMeta.js');
    const end = exportMetaSource.indexOf('\n};', start);
    const rowsBody = exportMetaSource.slice(start, end < 0 ? undefined : end);
    const labels = [...rowsBody.matchAll(/\[\s*(?=')/g)]
        .map((match) => literalValue(rowsBody, match.index + match[0].length).text);
    assert.ok(labels.includes('Timezone'), 'Report info extraction lost its fixed rows; update the extractor');
    const defaults = Object.fromEntries([...rowsBody.matchAll(/labelledRows\((\w+),\s*'([^']+)'/g)]
        .map(([, key, label]) => [key, label]));
    const callAt = exportBody.indexOf('appendReportInfoSheet(');
    assert.ok(callAt >= 0, 'the export no longer writes a Report info sheet (appendReportInfoSheet)');
    const open = exportBody.indexOf('{', callAt);
    const call = exportBody.slice(open, skipBalanced(exportBody, open));
    for (const key of ['asOf', 'filters', 'coverage', 'details']) {
        const property = new RegExp(`(?<![\\w$.])${key}\\s*:`).exec(call);
        if (!property) continue;
        const value = readValue(call, property.index + property[0].length).trim();
        const pairs = value.startsWith('[') ? pairLabels(value) : [];
        if (pairs.length) labels.push(...pairs.map((label) => (key === 'filters' ? `Filter: ${label}` : label)));
        else if (defaults[key]) labels.push(defaults[key]);
    }
    return labels;
}

/** Column headers and measure names of the showroom XLSX export, its Report
 *  info rows included. */
export function exportLabels(serviceSource, exportMetaSource) {
    assert.equal(typeof exportMetaSource, 'string', 'exportLabels needs the exportMeta.js source for the Report info rows');
    const start = serviceSource.indexOf('export const showroomsByRangeExportXlsx');
    assert.ok(start >= 0, 'showroomsByRangeExportXlsx is missing from salesInsights.service.js');
    const end = serviceSource.indexOf('\n};', start);
    const body = serviceSource.slice(start, end < 0 ? undefined : end);
    const labels = [];
    const arrayNamed = (name) => {
        const at = body.indexOf(`const ${name} = [`);
        assert.ok(at >= 0, `export array ${name} is missing`);
        const open = body.indexOf('[', at);
        return body.slice(open, skipBalanced(body, open));
    };
    for (const name of ['overallHeaders', 'byCatHeaders', 'headlineAoa']) labels.push(...literalsIn(name === 'headlineAoa'
        ? arrayNamed(name).slice(1, skipBalanced(arrayNamed(name), 1)) : arrayNamed(name)));
    const headline = body.slice(body.indexOf('const headlineAoa'), body.indexOf('const wsHeadline'));
    for (const match of headline.matchAll(/\[\s*[^,[\]\n]+?\s*,\s*(?=['`])/g)) {
        labels.push(literalValue(headline, match.index + match[0].length).text);
    }
    const summaryAt = body.indexOf('const summary = XLSX.utils.aoa_to_sheet([');
    assert.ok(summaryAt >= 0, 'export Summary sheet is missing');
    const summaryOpen = body.indexOf('[', summaryAt);
    const summary = body.slice(summaryOpen, skipBalanced(body, summaryOpen));
    for (const match of summary.matchAll(/\[\s*(?=['`])/g)) labels.push(literalValue(summary, match.index + match[0].length).text);
    labels.push(...reportInfoLabels(body, exportMetaSource));
    return labels.filter(hasText);
}

/* ─── Tests ────────────────────────────────────────────────────────────── */

const rows = parseDictionary(read(DICTIONARY));
const byKey = new Map(rows.map((row) => [row.field.Key, row]));
const consumerLabels = new Set(rows.flatMap((row) => codeSpans(row.field.Consumers).map(normalizeLabel)));

test('label extraction reads ternaries, templates and comparisons correctly', () => {
    assert.deepEqual(literalsIn("slug === 'kitty' ? 'Gross new value' : 'Actual'"), ['Gross new value', 'Actual']);
    assert.deepEqual(literalsIn('`Tier ${head.active_tier} achievement`'), ['Tier {} achievement']);
    assert.deepEqual(literalsIn('`Sale target ₹ (${targetMonth})`'), ['Sale target ₹ ({month})']);
    assert.deepEqual(dashboardLabels(`const C = [{ key: 'a', label: 'Alpha' }, { value: 'x', label: 'Sort only' }];
        <KpiCard label="Beta" deltas={[{ value: 1, label: 'vs LM · same showrooms' }]} />
        <span role="columnheader" className="num">Gamma</span>`), ['Beta', 'vs LM · same showrooms', 'Alpha', 'Gamma']);
});

test('every dictionary table row is one metric with all columns filled', () => {
    assert.ok(rows.length >= REQUIRED_KEYS.length, `expected at least ${REQUIRED_KEYS.length} rows, found ${rows.length}`);
    const problems = [];
    const seen = new Set();
    for (const row of rows) {
        const where = `${DICTIONARY}:${row.line}`;
        if (row.header.join('|') !== COLUMNS.join('|')) problems.push(`${where} header is not the standard 14 columns`);
        if (row.cells.length !== COLUMNS.length) problems.push(`${where} has ${row.cells.length} cells`);
        const key = row.field.Key;
        if (!/^[a-z][a-z0-9_]*$/.test(key)) problems.push(`${where} key "${key}" is not snake_case`);
        if (seen.has(key)) problems.push(`${where} duplicate key ${key}`);
        seen.add(key);
        for (const column of COLUMNS) if (!row.field[column]) problems.push(`${where} (${key}) has an empty ${column}`);
        if (!STATUSES.has(row.field.Status)) problems.push(`${where} (${key}) has unknown status "${row.field.Status}"`);
        if (!citationsIn(row.field['Formula and citation']).length) problems.push(`${where} (${key}) formula cites no code`);
    }
    assert.deepEqual(problems, []);
});

test('the required dashboard, CRM and stock metrics have rows', () => {
    assert.deepEqual(REQUIRED_KEYS.filter((key) => !byKey.has(key)), []);
});

test('FTD is defined as For The Day and its status matches the dashboards', () => {
    const ftd = byKey.get('ftd');
    assert.ok(ftd, 'ftd row is missing');
    assert.match(ftd.field.Meaning, /For The Day/);
    assert.match(ftd.field.Meaning, /OQ-01/);
    const shown = DASHBOARD_SOURCES.some((file) => /\bFTD\b/.test(read(file)));
    if (shown) assert.notEqual(ftd.field.Status, 'Not displayed', 'a dashboard now shows FTD; update the ftd row');
    else assert.equal(ftd.field.Status, 'Not displayed');
});

test('every code citation resolves to its file, line and anchor', () => {
    const strict = process.env.METRIC_DICTIONARY_STRICT_LINES === '1';
    const problems = [];
    const cache = new Map();
    const lines = (file) => {
        if (!cache.has(file)) cache.set(file, existsSync(path.join(ROOT, file)) ? read(file).split(/\r?\n/) : null);
        return cache.get(file);
    };
    const markdown = read(DICTIONARY);
    for (const { file, line, anchor } of citationsIn(markdown)) {
        const content = lines(file);
        const label = `${file}:${line}${anchor ? `#${anchor}` : ''}`;
        if (!content) { problems.push(`${label}: file not found`); continue; }
        if (line < 1 || line > content.length) { problems.push(`${label}: line outside ${content.length}-line file`); continue; }
        if (!anchor) continue;
        if (!content.some((text) => text.includes(anchor))) { problems.push(`${label}: anchor not in file`); continue; }
        const near = content.slice(Math.max(0, line - 3), line + 2).some((text) => text.includes(anchor));
        if (strict && !near) problems.push(`${label}: anchor not within two lines of the cited line`);
    }
    assert.deepEqual(problems, []);
});

test('every dashboard KPI, column, field and head label maps to a dictionary row', () => {
    const missing = [];
    for (const file of DASHBOARD_SOURCES) {
        const labels = dashboardLabels(read(file));
        assert.ok(labels.length > 0, `${file}: no labels extracted; update the extractor`);
        for (const label of new Set(labels)) if (!consumerLabels.has(normalizeLabel(label))) missing.push(`${file}: "${label}"`);
    }
    assert.deepEqual(missing, [], 'add these labels to a row\'s Consumers cell');
});

test('every showroom XLSX export column and measure maps to a dictionary row', () => {
    const labels = exportLabels(read(EXPORT_SERVICE), read(EXPORT_META));
    for (const expected of ['Total ₹', 'Sale target ₹ ({month})', 'Antique / PJWS ₹', 'Return ratio %', 'Timezone',
        'Filter: Showroom', 'Sales data as of']) {
        assert.ok(labels.includes(expected), `export extraction lost "${expected}"`);
    }
    const missing = [...new Set(labels)].filter((label) => !consumerLabels.has(normalizeLabel(label)));
    assert.deepEqual(missing, [], 'add these export labels to a row\'s Consumers cell');
});

test('dashboard head and category keys map to dictionary rows', () => {
    /* TARGET_HEADS drives the head strip and the target table on both dashboards;
       the category constants drive every category split and category_actuals. */
    const listAfter = (file, marker, pattern) => {
        const source = read(file);
        const at = source.indexOf(marker);
        assert.ok(at >= 0, `${file}: ${marker} not found`);
        const open = source.indexOf('[', at);
        return [...source.slice(open, skipBalanced(source, open)).matchAll(pattern)].map((match) => match[1]);
    };
    const heads = listAfter('web/src/components/sales/ShowroomTargetTable.jsx', 'export const TARGET_HEADS', /slug:\s*'([^']+)'/g);
    const categories = listAfter(EXPORT_SERVICE, 'const CATEGORY_SLUGS', /'([^']+)'/g);
    const categoryActuals = listAfter('backend/src/services/targetDashboard.rules.js', 'CATEGORY_ACTUAL_KEYS', /'([^']+)'/g);
    assert.deepEqual(heads, ['sale', 'diamond', 'antique', 'kitty']);
    assert.equal(categories.length, 4);
    assert.equal(categoryActuals.length, 4);
    const unmapped = [...heads, ...categories, ...categoryActuals].filter((slug) => !byKey.has(SLUG_KEYS[slug]));
    assert.deepEqual(unmapped, []);
});

test('the target document keeps its history with superseded markers, and the tracker links the dictionary', () => {
    const doc = read(TARGET_DOC);
    const lineWith = (text) => doc.split(/\r?\n/).filter((line) => line.includes(text));
    const qtyLines = lineWith('SUM(qty * finalsalepricewithtax)');
    assert.equal(qtyLines.length, 2, 'both historical qty formulas stay in place');
    for (const line of qtyLines) assert.match(line, /\[Superseded: S-1\]/);
    assert.match(lineWith('⚠️ **source TBD**')[0] || '', /\[Superseded: S-2\]/);
    assert.match(lineWith('(target value TBD)')[0] || '', /\[Superseded: S-3\]/);
    assert.match(lineWith('**Q-3 Kitty collection source**')[0] || '', /\[Superseded: S-2/);
    for (const note of ['S-1', 'S-2', 'S-3', 'S-4']) assert.match(doc, new RegExp(`\\*\\*${note} — Superseded`));
    assert.match(doc, /implementation\/metric-dictionary\.md/);
    assert.match(read(TRACKER), /\(metric-dictionary\.md\)/);
});
