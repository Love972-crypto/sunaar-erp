/* The phone More sheet offers every page the sidebar offers (24-Sep-2026).
 *
 *   More was a hand-written list, separate from the sidebar, so it drifted: an
 *   RSO saw "Incentive (₹)" in the desktop sidebar but could not reach it on a
 *   phone. The owner: "side bar me jo hai wo sab More me dikhana hai", as per role.
 *   More is now built from the sidebar itself; this checks it for every role.
 *
 *   node --test web/test/phone-more-parity.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const { buildSync } = createRequire(import.meta.url)('esbuild');
const bundle = buildSync({
    stdin: {
        contents: `export { navTreeFor, buildShellNavGroups } from './src/components/Sidebar.jsx';
export { buildPhoneNav, buildMoreSheet } from './src/anvatrix/shellNav.js';`,
        resolveDir: path.resolve(here, '..'), loader: 'js',
    },
    bundle: true, format: 'esm', platform: 'node', write: false, jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(here, '..', 'package.json')).href)});` },
    logLevel: 'silent',
});
const { navTreeFor, buildShellNavGroups, buildPhoneNav, buildMoreSheet } =
    await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const ROLES = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'inventory', 'vendor'];

const phoneFor = (role) => {
    const user = { role };
    const nav = buildShellNavGroups(navTreeFor(role), role, {});
    const tabs = buildPhoneNav(user, nav);
    const sheet = buildMoreSheet(user, nav, tabs);
    const reachable = new Set([...tabs.map((tab) => tab.to), ...sheet.flatMap((group) => group.items.map((item) => item.to))]);
    return { nav, tabs, sheet, reachable };
};

for (const role of ROLES) {
    test(`${role}: every sidebar page is a phone tab or in More`, () => {
        const { nav, reachable } = phoneFor(role);
        const missing = nav.flatMap((group) => group.items).map((item) => item.to).filter((to) => !reachable.has(to));
        assert.deepEqual(missing, [], `missing on phone: ${missing.join(', ')}`);
    });
}

test('an RSO reaches Incentive from More', () => {
    const { sheet, tabs } = phoneFor('user');
    assert.equal(tabs.some((tab) => tab.id === 'more'), true);
    assert.equal(sheet.flatMap((group) => group.items).some((item) => item.to === '/sales/incentive'), true);
});

test('More never repeats a page, and never repeats a bottom tab', () => {
    for (const role of ROLES) {
        const { sheet, tabs } = phoneFor(role);
        const to = sheet.flatMap((group) => group.items.map((item) => item.to));
        assert.equal(new Set(to).size, to.length, `${role} repeats a page`);
        for (const tab of tabs) if (tab.to) assert.equal(to.includes(tab.to), false, `${role} repeats tab ${tab.to}`);
    }
});

test('More keeps the sidebar groups, in the sidebar order', () => {
    const { nav, sheet } = phoneFor('user');
    const navLabels = nav.map((group) => group.label);
    const sheetLabels = sheet.map((group) => group.label).filter((label) => label !== 'Other');
    assert.deepEqual(sheetLabels, navLabels.filter((label) => sheetLabels.includes(label)));
});
