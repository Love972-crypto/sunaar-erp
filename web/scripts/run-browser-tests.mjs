#!/usr/bin/env node
/* ───────────────────────────────────────────────────────────────────────
   Browser regression runner.

   The checks under web/test/*.browser.cjs intercept every API request, so they
   read and change no live customer data and never reach the backend. They did
   need two things done by hand, which is why they were effectively never run:
   a Vite server already listening, and a Playwright install found through the
   PLAYWRIGHT_MODULE environment variable. Both are handled here.

   Usage:
     npm run test:browser                 # every *.browser.cjs
     npm run test:browser -- customer     # only files matching "customer"

   Browsers are a separate download from the npm package:
     npx playwright install chromium
   ─────────────────────────────────────────────────────────────────── */

import { readdirSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testDir = path.join(root, 'test');
const PORT = Number(process.env.CUSTOMER_BROWSER_PORT || 5199);
const origin = `http://127.0.0.1:${PORT}`;

const filters = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const files = readdirSync(testDir)
    .filter((name) => name.endsWith('.browser.cjs'))
    .filter((name) => !filters.length || filters.some((f) => name.toLowerCase().includes(f.toLowerCase())))
    .sort();

if (!files.length) {
    console.error(filters.length ? `No browser tests match: ${filters.join(', ')}` : 'No browser tests found.');
    process.exit(1);
}
if (!existsSync(path.join(root, 'node_modules', 'playwright'))) {
    console.error('Playwright is not installed. Run: npm install   (then: npx playwright install chromium)');
    process.exit(1);
}

const listening = () => new Promise((resolve) => {
    const socket = net.connect(PORT, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => { socket.destroy(); resolve(false); });
});

const waitForServer = async (deadlineMs = 60_000) => {
    const until = Date.now() + deadlineMs;
    while (Date.now() < until) {
        if (await listening()) return true;
        await new Promise((r) => setTimeout(r, 250));
    }
    return false;
};

let vite = null;
const alreadyUp = await listening();
if (alreadyUp) {
    console.log(`Reusing the server already on ${origin}`);
} else {
    console.log(`Starting Vite on ${PORT} …`);
    vite = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm',
        ['run', 'dev', '--', '--port', String(PORT), '--strictPort'],
        { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' });
    if (!await waitForServer()) {
        vite.kill();
        console.error(`Vite did not start on ${PORT} within 60s.`);
        process.exit(1);
    }
}

const results = [];
for (const file of files) {
    const child = spawn(process.execPath, [path.join(testDir, file)], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
            ...process.env,
            // The checks resolve Playwright through this, so a local install is found.
            PLAYWRIGHT_MODULE: process.env.PLAYWRIGHT_MODULE || 'playwright',
            CUSTOMER_BROWSER_URL: origin,
        },
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    const code = await new Promise((resolve) => child.on('close', resolve));
    results.push({ file, code, out });
    console.log(`${code === 0 ? 'PASS' : 'FAIL'}  ${file}`);
}

if (vite) { vite.kill(); }

const failed = results.filter((r) => r.code !== 0);
for (const result of failed) {
    console.log(`\n${'─'.repeat(70)}\n${result.file}\n${'─'.repeat(70)}`);
    console.log(result.out.slice(-3000));
}
console.log(`\n${results.length} browser checks · ${results.length - failed.length} passed · ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
