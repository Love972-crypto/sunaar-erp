import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const source = await fs.readFile(new URL('../src/api/payments.js', import.meta.url),'utf8');
const module = await import(`data:text/javascript;base64,${Buffer.from(source.replace("import { api } from './client.js';", `export const calls=[]; const api={get:async (url,options)=>{calls.push({url,options});return {data:{ok:true}};}};`)).toString('base64')}`);
test('all four payment reporting APIs retain applied multi-showroom scope and explicit all override', async () => {
    for (const method of ['insights','transactions','billHealth','gepIssued']) {
        await module.paymentsApi[method]({from:'2026-09-01',to:'2026-09-13',branchCodes:['BB','AA'],rows:true});
        const request = new URL(module.calls.at(-1).url,'http://fixture');
        assert.equal(request.searchParams.get('branchCodes'),'BB,AA');
        assert.equal(request.searchParams.get('from'),'2026-09-01');
        await module.paymentsApi[method]({branchCode:'OLD',branchCodes:[]});
        const all = new URL(module.calls.at(-1).url,'http://fixture');
        assert.equal(all.searchParams.get('branchCodes'),'');
        assert.equal(all.searchParams.get('branchCode'),'OLD');
    }
});
