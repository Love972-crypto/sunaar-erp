/* CLEANUP-R1-G8-FU6: every browser fixture that drives a Vite server calls
   assertFixtureServer(base) before it launches a browser.

   web/.env.local points VITE_PROXY_TARGET at the live API. A request a fixture
   does not intercept would reach it through the Vite proxy. Fixture mode
   (SUNAAR_QA_FIXTURE=1) forces both proxies at a dead port, and
   helpers/qaGuard.mjs's assertFixtureServer refuses to run against a server
   that does not report it (U121).

   web/test/run-fixtures.mjs already awaits that guard once for the server it
   starts, so a full `npm run test:browser` was covered. The gap this test
   closes is the standalone run — `node web/test/<name>.browser.mjs` against a
   server the runner did not start, which is how a single fixture is usually
   re-run. Every fixture now refuses that server on its own.

   Reads source files only; no server or browser starts:
     cd web && node --test test/fixture-guard.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/* Fixtures that never reach a server: they build their page with
   page.setContent() from stylesheets read off disk, so there is no origin for
   the dead-proxy guard to check and nothing it could protect. Each entry is
   verified below to make no navigation, so the list cannot rot into an excuse
   for a fixture that does drive a server. */
const NO_SERVER = new Set([
    'design-r3-g2.browser.mjs',
    'design-r4-g3.browser.mjs',
    'design-r4-g4-tokens.browser.mjs',
    'design-token-adoption.browser.mjs',
    'owner-round-styles.browser.mjs',
]);

const fixtures = fs.readdirSync(here).filter((name) => name.endsWith('.browser.mjs')).sort();
const sourceOf = (name) => fs.readFileSync(path.join(here, name), 'utf8');

test('web/test holds the browser fixtures this test walks', () => {
    assert.ok(fixtures.length >= 100, `expected the fixture set, saw ${fixtures.length}`);
    for (const name of NO_SERVER) {
        assert.ok(fixtures.includes(name), `${name} is listed as server-free but does not exist`);
    }
});

test('every server-driving fixture awaits assertFixtureServer before its first chromium.launch', () => {
    const late = [];
    const absent = [];
    let checked = 0;
    for (const name of fixtures) {
        if (NO_SERVER.has(name)) continue;
        const source = sourceOf(name);
        const launchAt = source.indexOf('chromium.launch(');
        assert.notEqual(launchAt, -1, `${name} launches no browser; it does not belong in web/test/*.browser.mjs`);
        const guardAt = source.indexOf('assertFixtureServer(');
        if (guardAt === -1) { absent.push(name); continue; }
        if (guardAt > launchAt) late.push(name);
        checked += 1;
    }
    assert.deepEqual(absent, [],
        "add `import { assertFixtureServer } from './helpers/qaGuard.mjs';` and `await assertFixtureServer(base);` before chromium.launch");
    assert.deepEqual(late, [], 'the guard must run BEFORE the browser starts, not after');
    assert.ok(checked >= 95, `expected every server-driving fixture to be checked, saw ${checked}`);
});

test('the guard is imported from the shared helper and called with the fixture’s own base', () => {
    const wrong = [];
    for (const name of fixtures) {
        if (NO_SERVER.has(name)) continue;
        const source = sourceOf(name);
        if (!/import\s*\{[^}]*\bassertFixtureServer\b[^}]*\}\s*from\s*'\.\/helpers\/qaGuard\.mjs'/.test(source)) {
            wrong.push(`${name}: not imported from ./helpers/qaGuard.mjs`);
            continue;
        }
        const call = /await assertFixtureServer\(([A-Za-z_$][\w$]*)\)/.exec(source);
        if (!call) { wrong.push(`${name}: the call is not awaited`); continue; }
        const identifier = call[1];
        /* That identifier really is this file's base URL, not some other
           variable that happens to be in scope. */
        const declared = new RegExp(`(?:const|let)\\s+${identifier}\\s*=[^;=\\n]*process\\.env\\.SUNAAR_QA_BASE`);
        if (!declared.test(source)) wrong.push(`${name}: ${identifier} is not the SUNAAR_QA_BASE constant`);
    }
    assert.deepEqual(wrong, []);
});

test('the server-free list names only fixtures that never navigate', () => {
    for (const name of NO_SERVER) {
        const source = sourceOf(name);
        assert.doesNotMatch(source, /\.goto\(/, `${name} navigates, so it must run the fixture-server guard`);
        /* A comment may still mention the variable (run-fixtures hands it to
           every child); what must not exist is a base URL built from it. */
        assert.doesNotMatch(source, /(?:const|let)\s+[A-Za-z_$][\w$]*\s*=[^;=\n]*process\.env\.SUNAAR_QA_BASE/,
            `${name} builds a base URL, so it must run the fixture-server guard`);
        assert.match(source, /setContent\(/, `${name} is listed as server-free but builds no page of its own`);
    }
});
