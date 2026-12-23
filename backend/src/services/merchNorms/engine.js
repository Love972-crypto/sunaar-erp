/* Merch norms — keeps the built model ready, so a page open never waits for the database.
 *
 *   latest date   built from io.fresh(): stock + sales lines + only the new snapshot day(s) of the
 *                 tag index (tagIndex.js). The model and the index are also kept as files in `dir`,
 *                 so after a restart the page opens from them at once while a fresh read runs.
 *                 Stale while revalidate: past `freshMs` the old model is still served and a new one
 *                 is built in the background; every `checkMs` a new snapshot day, or a change in the
 *                 selling showrooms of the branch master (a new showroom), is looked for.
 *   older date    (picked in the page's date box) io.old(): the one-query trace, 7–15 s on the first
 *                 open of that date, then kept for `oldMs`.
 *   payloads      each answer is turned into JSON and gzip once per model, not once per request.
 *
 * Shared by the API (merchNorms.service.js: direct reads) and the laptop bridge
 * (tools/merch-norms/erp-dev.mjs: reads over ssh). Nothing here writes to a database.
 *
 * io = { fresh({ indexUpTo }) → { masters, dates, stock, salesLines, chunks, upTo, full },
 *        old(date) → { masters, stock, sales }, dates() → { first, last } }
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildMerch, HEAD_OFFICE } from './build.js';
import { readConfig, configStamp } from './config.js';
import { createTagIndex, mergeChunk, traceSales, indexToJson, indexFromJson } from './tagIndex.js';

const INDEX_FILE = 'tag-index.json';
const MODEL_FILE = 'latest-model.json';
const httpError = (status, message) => Object.assign(new Error(message), { status });

export function createMerchEngine({ io, dir, log = (m) => console.log(m), freshMs = 30 * 60e3, checkMs = 10 * 60e3, oldMs = 3 * 60 * 60e3, maxOld = 3 }) {
    let index = null;          // tag index (latest date)
    let latest = null;         // { date, at, stamp, result, inputs? }
    let dates = null;          // { first, last }
    /* The selling showrooms (code:city) the latest model was built with, to spot a new showroom. */
    const shopsOf = (branches) => (Array.isArray(branches)
        ? branches.filter((b) => b[3] && b[4] && b[0] !== HEAD_OFFICE).map((b) => `${b[0]}:${b[2] ?? ''}`).join(',') : null);
    const onlyDates = (d) => (d ? { first: d.first ?? null, last: d.last ?? null } : d);
    let refreshing = null;     // the running refresh, one at a time
    let loaded = false;
    const old = new Map();     // date → { at, promise: inputs }
    const oldBuilt = new Map();// date → { stamp, at, result }
    const payloads = new WeakMap();

    /* ── files ─────────────────────────────────────────────────────────── */
    const file = (name) => path.join(dir, name);
    const save = (name, text) => {
        fs.promises.mkdir(dir, { recursive: true })
            .then(() => fs.promises.writeFile(file(name) + '.tmp', text))
            .then(() => fs.promises.rename(file(name) + '.tmp', file(name)))
            .catch((e) => log(`merch norms: could not save ${name}: ${e.message}`));
    };
    function load() {
        if (loaded) return;
        loaded = true;
        try { index = indexFromJson(fs.readFileSync(file(INDEX_FILE), 'utf8')); } catch { index = null; }
        try {
            const m = JSON.parse(fs.readFileSync(file(MODEL_FILE), 'utf8'));
            if (m?.result && m.date) { latest = { date: m.date, at: m.at || 0, stamp: m.stamp, result: m.result, shops: m.shops ?? null }; dates = m.dates || null; }
        } catch { /* none yet */ }
        if (latest) log(`merch norms: model of ${latest.date} loaded from disk (${index ? index.tags.size + ' tags in the index' : 'no tag index'})`);
    }

    /* ── latest date ───────────────────────────────────────────────────── */
    function refresh() {
        if (refreshing) return refreshing;
        refreshing = (async () => {
            const t0 = Date.now();
            const data = await io.fresh({ indexUpTo: index?.upTo ?? null });
            const t1 = Date.now();
            if (!data.stock) throw httpError(404, 'No stock snapshot yet.');
            const idx = data.full || !index ? createTagIndex() : index;
            for (const rows of data.chunks) mergeChunk(idx, rows);
            idx.upTo = data.upTo;
            index = idx;
            const sales = traceSales(data.salesLines, idx);
            const stamp = configStamp();
            const inputs = { masters: data.masters, stock: data.stock, sales, diamondNorms: data.diamondNorms ?? null, branches: data.branches ?? null };
            const result = buildMerch({ ...inputs, ...readConfig() });
            latest = { date: data.stock.stockDate, at: Date.now(), stamp, result, inputs, shops: shopsOf(data.branches) };
            dates = onlyDates(data.dates);
            save(INDEX_FILE, indexToJson(idx));
            save(MODEL_FILE, JSON.stringify({ date: latest.date, at: latest.at, stamp, dates, shops: latest.shops, result }));
            log(`merch norms: ${latest.date} read in ${((t1 - t0) / 1000).toFixed(1)} s (${data.full ? 'whole tag index, ' : ''}${data.chunks.reduce((n, c) => n + c.length, 0)} index rows), built in ${Date.now() - t1} ms`);
            return latest;
        })().finally(() => { refreshing = null; });
        return refreshing;
    }
    const background = () => refresh().catch((e) => log(`merch norms: refresh failed: ${e.message}`));

    async function latestModel() {
        load();
        if (!latest) await refresh();
        else if (Date.now() - latest.at > freshMs) background();
        if (latest.stamp !== configStamp()) {
            if (latest.inputs) {
                const stamp = configStamp();
                latest = { ...latest, stamp, result: buildMerch({ ...latest.inputs, ...readConfig() }) };
                save(MODEL_FILE, JSON.stringify({ date: latest.date, at: latest.at, stamp, dates, shops: latest.shops, result: latest.result }));
            } else background();   // a model from disk: shown once more, rebuilt in a few seconds
        }
        return latest.result;
    }

    /* ── an older date ─────────────────────────────────────────────────── */
    async function olderModel(date) {
        let hit = old.get(date);
        if (!hit || Date.now() - hit.at > oldMs) {
            const promise = io.old(date).catch((e) => { old.delete(date); throw e; });
            hit = { at: Date.now(), promise };
            old.set(date, hit);
            oldBuilt.delete(date);
            while (old.size > maxOld) { const k = old.keys().next().value; old.delete(k); oldBuilt.delete(k); }
        }
        const inputs = await hit.promise;
        if (!inputs.stock.rows.length) throw httpError(404, `No stock on ${date}.`);
        const stamp = configStamp();
        const built = oldBuilt.get(date);
        if (built && built.stamp === stamp && built.at >= hit.at) return built.result;
        const result = buildMerch({ ...inputs, ...readConfig() });
        oldBuilt.set(date, { stamp, at: Date.now(), result });
        return result;
    }

    /** The built model for a stock date (default: the latest snapshot). */
    async function getMerch({ date = '' } = {}) {
        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw httpError(400, 'date must be YYYY-MM-DD.');
        load();
        if (!date || date === latest?.date) return latestModel();
        if (!latest) await refresh();
        if (date === latest.date) return latestModel();
        if (dates?.last && date === dates.last && date > latest.date) { await refresh(); return latestModel(); }
        return olderModel(date);
    }

    /** { first, last } stock dates, for the date box. */
    async function getDates() {
        load();
        if (!dates) await refresh();
        return onlyDates(dates);
    }

    /** JSON + gzip of one answer ('site-data' | 'current' | 'history' | 'catalog'), made once per model. */
    async function payload(name, opts) {
        const m = await getMerch(opts);
        if ((name === 'catalog' && !m.catalog) || (name === 'transfer' && !m.transfer)) {   // a model kept from before these views
            background();
            throw httpError(503, 'The piece list is being made. Please try again in a minute.');
        }
        let cache = payloads.get(m);
        if (!cache) payloads.set(m, cache = {});
        if (!cache[name]) {
            const value = name === 'site-data' ? { stockDate: m.current.stockDate, imports: m.imports, turn: m.turn, pw: m.pw ?? null, showrooms: m.showrooms ?? null }
                : name === 'current' ? { current: m.current, snapshot: m.snapshot }
                    : name === 'history' ? m.history
                        : name === 'catalog' ? m.catalog
                            : name === 'transfer' ? m.transfer : null;
            if (!value) throw httpError(404, 'Unknown merch payload.');
            const body = Buffer.from(JSON.stringify(value));
            cache[name] = { body, gz: zlib.gzipSync(body, { level: 6 }) };
        }
        return cache[name];
    }

    /** Loads the files, then keeps the latest date fresh in the background. */
    function start({ delayMs = 0 } = {}) {
        load();
        const check = async () => {
            if (refreshing) return;
            if (!latest || Date.now() - latest.at > freshMs) return background();
            try {
                const d = await io.dates();
                if (d?.last && d.last !== latest.date) return background();
                if (d?.shops != null && d.shops !== latest.shops) {
                    log(`merch norms: showrooms changed (${latest.shops ?? 'not known'} → ${d.shops}), rebuilding`);
                    return background();
                }
                dates = onlyDates(d) || dates;
            } catch (e) { log(`merch norms: date check failed: ${e.message}`); }
        };
        setTimeout(check, delayMs).unref?.();
        setInterval(check, checkMs).unref?.();
    }

    return { getMerch, getDates, payload, start, refresh };
}
