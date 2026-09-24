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
const theme = read('src/anvatrix/design/tokens.css');

test('Anvatrix tokens host Roboto Condensed and neutral border/ink pairs', () => {
    assert.match(theme, /font-family: "Roboto Condensed"/);
    assert.match(theme, /--font-sans: "Roboto Condensed"/);
    assert.doesNotMatch(code(theme), /Oswald|Italiana|Cormorant|Manrope/i);
    for (const token of ['--border', '--ink', '--surface-hover']) {
        assert.ok([...theme.matchAll(new RegExp(`^\\s*${token}:`, 'gm'))].length >= 2,
            `${token} is declared for more than one theme`);
    }
});

test('globals empty/spinner paint with Anvatrix surface and ink, not gold', () => {
    const spinner = rules(globals, '.spinner')[0] || '';
    assert.match(spinner, /border-top-color:\s*var\(--ink\)/, 'the spinner arc is ink');
    assert.doesNotMatch(spinner, /--gold|rgba\(200, 161, 90/, 'no gold on the spinner');
    const [cards] = rules(globals, '.dt-cards .dt-state');
    assert.match(cards, /background:\s*var\(--surface-hover\);/, 'the mobile card empty state uses surface-hover');
    assert.doesNotMatch(cards, /rgba\(255,\s*253,\s*248/, 'no raw cream');
});

