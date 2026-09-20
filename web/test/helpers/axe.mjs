/* Automated accessibility check for browser fixtures (OA-U105).

   How it works:
     1. The fixture renders a page state it already asserts (loaded list,
        open drawer, …) and then calls
            await checkAccessibility(page, 'vendor orders list 1440', report.accessibility);
     2. The helper injects axe-core into that page with page.addScriptTag,
        from this repository's own devDependency (web/node_modules/axe-core/
        axe.min.js, resolved with require.resolve). Nothing is fetched from
        the network and axe-core is never imported by web/src.
     3. axe runs over the whole document with the WCAG 2.0/2.1 A and AA rule
        tags (wcag2a, wcag2aa), reporting violations only.
     4. A 'serious' or 'critical' violation fails the fixture: the thrown
        error names the rule, its help text and up to five offending
        selectors. 'minor' and 'moderate' ones are logged to the console and
        kept in the report, and never fail the run.
     5. Only a defect in a component the fixture's pages do not own (a shared
        component) and already recorded as a follow-up may be listed in the
        call's `known` option, by rule id and element selector. It is logged
        as KNOWN and kept in the report; any other node still fails.
     6. A fixture that lists `known` entries calls assertKnownStillMatched
        after its last check: an entry that matched no node in the whole run
        is stale (its follow-up landed, or the markup moved) and fails the
        run, so it is removed instead of silently excusing a later defect.
   A result entry { label, blocking, minor } is pushed to the optional
   `results` array so the fixture's JSON evidence shows every check. */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const AXE_SCRIPT = require.resolve('axe-core/axe.min.js');
export const AXE_TAGS = Object.freeze(['wcag2a', 'wcag2aa']);
const BLOCKING = new Set(['serious', 'critical']);

const describe = (violation) => {
    const targets = violation.nodes.slice(0, 5).map((node) => `      ${node}`).join('\n');
    return `  [${violation.impact}] ${violation.id}: ${violation.help}\n${targets}`;
};

/** Runs axe (wcag2a + wcag2aa) on the page as rendered now. Throws on any
 *  serious or critical violation; logs the rest.
 *
 *  known: [{ id, selector, followUp }] names a serious/critical defect that
 *  lives outside the fixture's own page files (a shared component) and is
 *  already recorded as a follow-up. A node of rule `id` whose element matches
 *  `selector` is reported as KNOWN, loudly, instead of failing; every other
 *  node of that rule, and every other rule, still fails. Remove the entry
 *  when its follow-up lands. */
export const checkAccessibility = async (page, label, results, { known = [] } = {}) => {
    const loaded = await page.evaluate(() => typeof window.axe === 'object' && typeof window.axe.run === 'function');
    if (!loaded) await page.addScriptTag({ path: AXE_SCRIPT });
    const violations = await page.evaluate(async ({ tags, knownRules }) => {
        const outcome = await window.axe.run(document, {
            runOnly: { type: 'tag', values: tags },
            resultTypes: ['violations'],
        });
        const knownRuleOf = (id, target) => knownRules.findIndex((rule) => {
            if (rule.id !== id) return false;
            try {
                const element = target.length === 1 ? document.querySelector(target[0]) : null;
                return Boolean(element && element.matches(rule.selector));
            } catch {
                return false;
            }
        });
        return outcome.violations.map((violation) => ({
            id: violation.id,
            impact: violation.impact,
            help: violation.help,
            nodes: violation.nodes.map((node) => {
                /* Colour contrast names the measured pair, so the fix is obvious. */
                const data = node.any?.[0]?.data;
                const detail = data && data.contrastRatio != null
                    ? ` (${data.fgColor} on ${data.bgColor} = ${data.contrastRatio}:1, needs ${data.expectedContrastRatio})`
                    : '';
                const knownRule = knownRuleOf(violation.id, node.target);
                return { target: `${node.target.join(' ')}${detail}`, known: knownRule >= 0, knownRule };
            }),
        }));
    }, { tags: [...AXE_TAGS], knownRules: known.map(({ id, selector }) => ({ id, selector })) });
    const pick = (violation, wantKnown) => ({ ...violation, nodes: violation.nodes.filter((node) => node.known === wantKnown).map((node) => node.target) });
    const serious = violations.filter((violation) => BLOCKING.has(violation.impact));
    const blocking = serious.map((violation) => pick(violation, false)).filter((violation) => violation.nodes.length);
    const knownHits = serious.map((violation) => pick(violation, true)).filter((violation) => violation.nodes.length);
    const minor = violations.filter((violation) => !BLOCKING.has(violation.impact)).map((violation) => pick(violation, false));
    /* Which `known` entries excused a serious node in this check (for assertKnownStillMatched). */
    const knownMatched = [...new Set(serious.flatMap((violation) => violation.nodes.filter((node) => node.known).map((node) => node.knownRule)))]
        .sort((a, b) => a - b).map((index) => ({ id: known[index].id, selector: known[index].selector }));
    const NL = String.fromCharCode(10);
    for (const violation of minor) console.log(`axe (${label}) minor:${NL}${describe(violation)}`);
    for (const violation of knownHits) {
        const followUp = known.find((entry) => entry.id === violation.id)?.followUp || 'follow-up recorded';
        console.log(`axe (${label}) KNOWN ${violation.impact}, tracked outside this page (${followUp}):${NL}${describe(violation)}`);
    }
    results?.push({
        label,
        blocking: blocking.map((violation) => ({ id: violation.id, impact: violation.impact, nodes: violation.nodes.slice(0, 5) })),
        known: knownHits.map((violation) => ({ id: violation.id, impact: violation.impact, nodes: violation.nodes.slice(0, 5) })),
        known_matched: knownMatched,
        minor: minor.map((violation) => ({ id: violation.id, impact: violation.impact, count: violation.nodes.length })),
    });
    if (blocking.length) {
        throw new Error(`axe found ${blocking.length} serious/critical accessibility violation(s) on ${label}:${NL}${blocking.map(describe).join(NL)}`);
    }
    return { blocking, known: knownHits, knownMatched, minor };
};

/** Call once after a fixture's last checkAccessibility: throws when a `known`
 *  entry matched no node in any check of the run (results = the array every
 *  check pushed to). A stale exemption is removed, never left to excuse a
 *  future violation. */
export const assertKnownStillMatched = (results, known = []) => {
    const matched = new Set((results || []).flatMap((entry) => (entry.known_matched || []).map((rule) => `${rule.id}|${rule.selector}`)));
    const stale = known.filter((entry) => !matched.has(`${entry.id}|${entry.selector}`));
    if (stale.length) {
        throw new Error(`axe: known exemption(s) matched no node in this run; remove them: ${stale.map((entry) => `${entry.id} (${entry.selector})`).join(', ')}`);
    }
};
