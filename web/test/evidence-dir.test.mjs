/* U015: a passing browser fixture never leaves a stale `<name>-failure.png`.

   helpers/evidenceDir.mjs exports clearStaleFailure(dir, fileName). Every
   fixture that writes a failure screenshot calls it at start-up, before any
   browser launches, with the exact file name it writes on failure. A failing
   run still writes a fresh screenshot; a passing run leaves none, so the
   evidence folder can no longer pair a clean JSON report with an old failure
   image. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/* Fixtures that still write a failure screenshot without clearing it first.
   Each needs the same one-line start-up call; the entry comes off this list when
   it lands (the last test fails on a stale entry so the list cannot rot). The
   list is EMPTY: every fixture in web/test now clears its own screenshot, and a
   new one must do the same rather than be added here. */
const PENDING = new Set([]);

const FAILURE_NAME = /(['"`])([^'"`\s]*-failure\.png)\1/g;

/* Failure names a fixture writes, and the names it clears before launching. */
const inspect = (source) => {
    const launchAt = source.search(/chromium\.launch\(/);
    const written = new Set();
    const clearedBeforeLaunch = new Set();
    const clearCalls = [...source.matchAll(/clearStaleFailure\(([^;\n]*)\);/g)];
    for (const match of source.matchAll(FAILURE_NAME)) {
        const call = clearCalls.find((c) => match.index >= c.index && match.index < c.index + c[0].length);
        if (!call) written.add(match[2]);
        else if (launchAt === -1 || call.index < launchAt) clearedBeforeLaunch.add(match[2]);
    }
    return { launchAt, written, clearedBeforeLaunch };
};

const fixtures = fs.readdirSync(here).filter((name) => name.endsWith('.browser.mjs')).sort();

test('clearStaleFailure removes only the named screenshot', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunaar-u015-'));
    try {
        const keep = ['auth-browser.json', 'auth-error-1440.png', 'auth-error-360.png', 'other-failure.png'];
        for (const name of [...keep, 'auth-failure.png']) fs.writeFileSync(path.join(dir, name), 'x');
        clearStaleFailure(dir, 'auth-failure.png');
        assert.equal(fs.existsSync(path.join(dir, 'auth-failure.png')), false);
        assert.deepEqual(fs.readdirSync(dir).sort(), keep.sort());
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('clearStaleFailure is a no-op for a missing file, a missing folder or no folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunaar-u015-'));
    try {
        assert.doesNotThrow(() => clearStaleFailure(dir, 'never-written-failure.png'));
        assert.doesNotThrow(() => clearStaleFailure(path.join(dir, 'not-created-yet'), 'x-failure.png'));
        /* Fixtures that keep evidence only when SUNAAR_QA_EVIDENCE_DIR is set pass '' or null. */
        assert.doesNotThrow(() => clearStaleFailure('', 'x-failure.png'));
        assert.doesNotThrow(() => clearStaleFailure(null, 'x-failure.png'));
        assert.equal(fs.existsSync(path.join(dir, 'not-created-yet')), false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('every fixture clears the exact failure screenshot it writes before a browser launches', () => {
    const missing = [];
    let checked = 0;
    for (const name of fixtures) {
        if (PENDING.has(name)) continue;
        const { launchAt, written, clearedBeforeLaunch } = inspect(fs.readFileSync(path.join(here, name), 'utf8'));
        if (!written.size) continue;
        assert.notEqual(launchAt, -1, `${name} writes a failure screenshot but no chromium.launch( was found`);
        checked += 1;
        for (const fileName of written) {
            if (!clearedBeforeLaunch.has(fileName)) missing.push(`${name}: ${fileName}`);
        }
    }
    assert.deepEqual(missing, [], 'call clearStaleFailure(<output dir>, <that name>) at start-up, before chromium.launch');
    assert.ok(checked >= 38, `expected the U015 fixtures to be checked, saw ${checked}`);
});

test('the pending list names only fixtures that still need the call', () => {
    for (const name of PENDING) {
        const file = path.join(here, name);
        if (!fs.existsSync(file)) assert.fail(`${name} no longer exists; drop it from PENDING`);
        const { written, clearedBeforeLaunch } = inspect(fs.readFileSync(file, 'utf8'));
        const stillMissing = [...written].some((fileName) => !clearedBeforeLaunch.has(fileName));
        assert.ok(stillMissing, `${name} now clears its failure screenshot; drop it from PENDING`);
    }
});
