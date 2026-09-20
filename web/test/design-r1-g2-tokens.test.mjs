/* DESIGN-R1-G2-FU5: three raw colour literals in web/src/styles/globals.css
 * replaced by theme tokens, changing nothing else about the rules.
 *
 * Reads source files only. Nothing is written, no server or browser starts:
 *   node --test web/test/design-r1-g2-tokens.test.mjs
 *
 * What is proved here:
 *   - the `.mini-spinner, .spinner` override no longer spins a gold arc on a
 *     gold track. The project rule is that gold is for actions only, so the
 *     track is a neutral border token and the arc is the same ink the base
 *     rule at the top of globals.css already uses.
 *   - `.dt-cards .dt-state` and `.sales-audit-page .empty, .sales-page .empty`
 *     carry the platinum surface token instead of the raw cream
 *     rgba(255, 253, 248, 0.6), which had no dark-mode value at all.
 *   - the `!important` on the third rule is untouched, so specificity is
 *     unchanged.
 * The ~40 other rgba(255, 253, 248, …) literals elsewhere in globals.css are
 * deliberately out of scope for this item and are not asserted here. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
/** Declarations of every rule whose selector list is exactly `selector`. */
const rules = (css, selector) => {
    const found = [...code(css).matchAll(new RegExp(`(?:^|[}\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
    assert.ok(found.length, `rule ${selector} exists`);
    return found;
};

const globals = read('src/styles/globals.css');
const theme = read('src/styles/theme.css');

test('the shared spinner override is two tokens, never two golds', () => {
    const [override] = rules(globals, '.mini-spinner,\n.spinner');
    assert.match(override, /border-color:\s*var\(--color-border\)/, 'the track is a neutral border token');
    assert.match(override, /border-top-color:\s*var\(--color-text\)/, 'the arc is the ink the base rule spins');
    assert.doesNotMatch(override, /--gold|rgba\(200, 161, 90/, 'no gold is left on either side');
    /* The base rule it overrides is still the neutral one, so the override no
       longer changes the spinner's hue — only the reading of the two tokens. */
    const [base] = rules(globals, '.mini-spinner');
    assert.match(base, /border-top-color:\s*var\(--text\)/, 'the base arc is still ink');
    /* Both tokens have a light and a dark value, which the raw rgba did not. */
    for (const token of ['--color-border', '--color-text']) {
        assert.ok([...theme.matchAll(new RegExp(`^\\s*${token}:`, 'gm'))].length >= 2,
            `${token} is declared for light and dark`);
    }
});

test('the two table empty states use the platinum surface token, not raw cream', () => {
    const [cards] = rules(globals, '.dt-cards .dt-state');
    assert.match(cards, /background:\s*var\(--color-surface-muted\);/, 'the mobile card empty state is platinum');
    const [empty] = rules(globals, '.sales-audit-page .empty,\n.sales-page .empty');
    assert.match(empty, /background:\s*var\(--color-surface-muted\) !important;/,
        'the audit/sales empty state is platinum and keeps its !important');
    assert.match(empty, /margin:\s*14px 0 !important/, 'nothing else about the rule changed');
    for (const declarations of [cards, empty]) {
        assert.doesNotMatch(declarations, /rgba\(255,\s*253,\s*248/, 'no raw cream survives in these two rules');
    }
    assert.match(theme, /^\s*--color-surface-muted:/m, 'the token is declared');
    assert.ok([...theme.matchAll(/^\s*--color-surface-muted:/gm)].length >= 2,
        '--color-surface-muted has a dark value too, which the cream literal never had');
});
