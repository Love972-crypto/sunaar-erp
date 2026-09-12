#!/usr/bin/env node
/* ───────────────────────────────────────────────────────────────────────
   Backend test runner.

   Why this exists rather than `node --test test/`:
   every test file closes the shared pg pool in its own `test.after`, so the
   moment two files share one process the first file's `pool.end()` tears the
   pool out from under the rest and the run fails with a bare "test failed".
   Each file therefore gets its own process. That also keeps a file's pool
   monkey-patching from leaking into the next one.

   Usage:
     node scripts/run-tests.mjs                 # every test/*.test.js
     node scripts/run-tests.mjs customer        # only files matching "customer"
     node scripts/run-tests.mjs --concurrency=1 # serial (default: 4)
   ─────────────────────────────────────────────────────────────────── */

import { readdirSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testDir = path.join(root, 'test');

const args = process.argv.slice(2);
const concurrencyArg = args.find((arg) => arg.startsWith('--concurrency='));
const concurrency = Math.max(1, Number(concurrencyArg?.split('=')[1]) || Math.min(4, os.cpus().length));
const filters = args.filter((arg) => !arg.startsWith('--'));

const files = readdirSync(testDir)
    .filter((name) => name.endsWith('.test.js'))
    .filter((name) => !filters.length || filters.some((filter) => name.toLowerCase().includes(filter.toLowerCase())))
    .sort();

if (!files.length) {
    console.error(filters.length ? `No test files match: ${filters.join(', ')}` : 'No test files found.');
    process.exit(1);
}

/* Tests that touch the database read connection details from .env, exactly as
   the app does. Node loads it only when the file is actually there. */
const envArgs = existsSync(path.join(root, '.env')) ? [`--env-file=${path.join(root, '.env')}`] : [];

const COUNTS = /^# (pass|fail|skipped|todo) (\d+)$/;
const results = [];

const runOne = (file) => new Promise((resolve) => {
    const child = spawn(process.execPath, [...envArgs, '--test', '--test-reporter=tap', path.join(testDir, file)], {
        cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('close', (code) => {
        const counts = { pass: 0, fail: 0, skipped: 0, todo: 0 };
        for (const line of out.split('\n')) {
            const match = COUNTS.exec(line.trim());
            if (match) counts[match[1]] = Number(match[2]);
        }
        results.push({ file, code, counts, out, err });
        const label = code === 0 ? 'PASS' : 'FAIL';
        console.log(`${label}  ${file.padEnd(42)} ${counts.pass} passed`
            + (counts.fail ? `, ${counts.fail} FAILED` : '')
            + (counts.skipped ? `, ${counts.skipped} skipped` : ''));
        resolve();
    });
});

const queue = [...files];
await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) await runOne(queue.shift());
}));

const failed = results.filter((result) => result.code !== 0);
for (const result of failed) {
    console.log(`\n${'─'.repeat(70)}\n${result.file}\n${'─'.repeat(70)}`);
    // TAP failure blocks plus anything the process wrote to stderr.
    const detail = result.out.split('\n').filter((line) => /^not ok |^\s+(error|code|failureType|stack):/.test(line));
    console.log(detail.length ? detail.join('\n') : result.out.slice(-2000));
    if (result.err.trim()) console.log(result.err.trim().slice(-2000));
}

const total = results.reduce((sum, result) => ({
    pass: sum.pass + result.counts.pass,
    fail: sum.fail + result.counts.fail,
    skipped: sum.skipped + result.counts.skipped,
}), { pass: 0, fail: 0, skipped: 0 });

console.log(`\n${results.length} files · ${total.pass} passed · ${total.fail} failed`
    + (total.skipped ? ` · ${total.skipped} skipped` : '')
    + (failed.length ? ` · ${failed.length} file(s) errored` : ''));
process.exit(failed.length || total.fail ? 1 : 0);
