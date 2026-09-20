/* U245: the Stock Overview lists and the stock drill-down download the
   server XLSX exports (requireExport('stock')) instead of building CSVs in
   the browser. The API client is replaced by a recorder, as in
   payments-api.test.mjs; no request leaves the process. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { attachmentName, readBlobError } from '../src/utils/workbookDownload.js';

const source = await fs.readFile(new URL('../src/api/stock.js', import.meta.url), 'utf8');
const stub = `export const calls=[]; const api={get:async (url,options)=>{calls.push({url,options});return {data:new Blob(['PK']),headers:{'content-disposition':'attachment; filename="server.xlsx"'}};}};`;
assert.ok(source.includes("import { api } from './client.js';"));
const module = await import(`data:text/javascript;base64,${Buffer.from(source.replace("import { api } from './client.js';", stub)).toString('base64')}`);
const { stockApi, calls } = module;
const last = () => { const call = calls.at(-1); return { ...call, request: new URL(call.url, 'http://fixture') }; };

test('overview exports carry the on-screen date, search and sort and return the whole blob response', async () => {
    for (const [method, path] of [['overviewBranchesExportXlsx', '/stock/overview/branches/export.xlsx'], ['overviewVendorsExportXlsx', '/stock/overview/vendors/export.xlsx']]) {
        const response = await stockApi[method]({ date: '2026-09-12', q: 'Missing showroom', sortBy: 'age_ho' });
        const { request, options } = last();
        assert.equal(request.pathname, path);
        assert.deepEqual(Object.fromEntries(request.searchParams), { date: '2026-09-12', q: 'Missing showroom', sortBy: 'age_ho' });
        assert.equal(options.responseType, 'blob');
        assert.equal(options.timeout, 120_000);
        assert.equal(response.headers['content-disposition'], 'attachment; filename="server.xlsx"', 'The response keeps its headers for the filename.');
        await stockApi[method]({ date: '2026-09-12' });
        assert.deepEqual(Object.fromEntries(last().request.searchParams), { date: '2026-09-12' }, 'Empty search and sort are not sent.');
    }
});

test('the drill-down export sends the list filters without paging, keeps zero weight bounds and passes the abort signal', async () => {
    const controller = new AbortController();
    await stockApi.byCategoryExportXlsx('gold-plain', {
        date: '2026-09-13', q: 'G1', page: 3, perPage: 15, limit: 50,
        product: 'Fixture Ring', branchId: '2', branchCode: 'QA02', vendor: 'Maker', karat: '22', mfgType: 'CAST', slabMin: 0, slabMax: '10',
    }, { signal: controller.signal });
    const { request, options } = last();
    assert.equal(request.pathname, '/stock/by-category/gold-plain/export.xlsx');
    assert.deepEqual(Object.fromEntries(request.searchParams), {
        date: '2026-09-13', q: 'G1', product: 'Fixture Ring', branchId: '2', branchCode: 'QA02',
        vendor: 'Maker', karat: '22', mfgType: 'CAST', slabMin: '0', slabMax: '10',
    });
    assert.equal(options.responseType, 'blob');
    assert.equal(options.signal, controller.signal);
});

test('the paged tag list keeps its query unchanged', async () => {
    await stockApi.byCategory('diamond', { date: '2026-09-13', q: 'D', page: 2, perPage: 15, slabMin: '', slabMax: null }, {});
    const { request, options } = last();
    assert.equal(request.pathname, '/stock/by-category/diamond');
    assert.deepEqual(Object.fromEntries(request.searchParams), { date: '2026-09-13', q: 'D', page: '2', perPage: '15' });
    assert.equal(options.timeout, 60_000);
    assert.equal(options.responseType, undefined);
});

test('the saved file keeps the server name, else the fallback', () => {
    assert.equal(attachmentName({ 'content-disposition': 'attachment; filename="stock-showrooms-overview-2026-09-12.xlsx"' }, 'x.xlsx'), 'stock-showrooms-overview-2026-09-12.xlsx');
    assert.equal(attachmentName({ 'content-disposition': "attachment; filename*=UTF-8''stock%20tags.xlsx" }, 'x.xlsx'), 'stock tags.xlsx');
    assert.equal(attachmentName({}, 'fallback.xlsx'), 'fallback.xlsx');
    assert.equal(attachmentName(undefined, 'fallback.xlsx'), 'fallback.xlsx');
});

test('a failed blob export exposes the server message (422 EXPORT_TOO_LARGE)', async () => {
    const message = 'The export is limited to 1,00,000 rows. Narrow the search or the filters and export again.';
    const error = { message: 'Request failed with status code 422', response: { status: 422, data: new Blob([JSON.stringify({ code: 'EXPORT_TOO_LARGE', message })]) } };
    const decoded = await readBlobError(error);
    assert.equal(decoded.response.data.message, message);
    assert.equal(decoded.response.data.code, 'EXPORT_TOO_LARGE');
    assert.equal(decoded.response.status, 422);
    const plain = new Error('Wait for the search to finish before exporting.');
    assert.equal(await readBlobError(plain), plain, 'A non-blob error is returned unchanged.');
    const html = { response: { status: 502, data: new Blob(['<html>bad gateway</html>']) } };
    assert.equal(await readBlobError(html), html, 'An unreadable body keeps the original error.');
});
