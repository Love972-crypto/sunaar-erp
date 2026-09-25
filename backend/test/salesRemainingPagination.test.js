import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { stubReportingConnection, paginationRoster } from './helpers/reportingConnection.js';
import {
    getBranchesList,
    getRsos,
    getShowroomsByRange,
} from '../src/controllers/sales.controller.js';
import { clearCache } from '../src/lib/responseCache.js';

const RANGE = { from: '2025-01-01', to: '2025-01-31' };
const MANAGER = { role: 'manager', branch_ids: [7, 8] };
const PAGE_CASES = [
    { page: 1, perPage: undefined, offset: 0 },
    { page: 2, perPage: 10, offset: 1 * PAGINATION_PAGE_SIZE },
    { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
    { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
];

const responseHarness = () => ({
    statusCode: 200,
    payload: undefined,
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(payload) {
        this.payload = payload;
        return this;
    },
});

const queryFor = (current, extra = {}) => {
    const query = { ...RANGE, page: String(current.page), ...extra };
    if (current.perPage !== undefined) query.perPage = String(current.perPage);
    return query;
};

const listMetadata = (payload) => ({
    range: payload.range,
    page: payload.page,
    perPage: payload.perPage,
    total: payload.total,
    pages: payload.pages,
    sortBy: payload.sortBy,
    grandValue: payload.grandValue,
});

test('sales RSO list fixes omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE while preserving filters, scope, mix, and current branch', async () => {
    const originalQuery = pool.query;
    const restoreConnection=stubReportingConnection(pool,paginationRoster);
    const calls = [];

    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });

        if (/SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i.test(sql)) {
            return { rows: [{ total: 123 }] };
        }
        if (/AS grand/i.test(sql)) {
            return { rows: [{ grand: 2000 }] };
        }
        if (/AS group_key/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
            return {
                rows: [{
                    group_key: 'E:123',
                    name: 'Alice 123',
                    pieces: 10,
                    bills: 2,
                    value: 1000,
                    avg_ticket: 500,
                    net_weight: 5,
                    dmd_carat: 0,
                    discount: 0,
                }],
            };
        }
        if (/SELECT DISTINCT ON/i.test(sql)) {
            return {
                rows: [{
                    group_key: 'E:123',
                    code: 'BR7',
                    name: 'Branch Seven',
                    last_sale_date: RANGE.to,
                }],
            };
        }
        if (/AS cat/i.test(sql) && /GROUP BY 1, 2/i.test(sql)) {
            return {
                rows: [{
                    group_key: 'E:123',
                    cat: 'gold-plain',
                    value: 1000,
                    pieces: 10,
                }],
            };
        }

        throw new Error(`Unexpected SQL in sales RSO pagination test: ${sql}`);
    };

    try {
        for (const current of PAGE_CASES) {
            calls.length = 0;
            const res = responseHarness();

            await getRsos({
                user: MANAGER,
                query: queryFor(current, {
                    cat: 'gold-plain',
                    q: ' Alice ',
                    sortBy: 'pieces',
                    withMix: '1',
                    withBranch: '1',
                    branchCode: ' br7 ',
                }),
            }, res);

            assert.equal(res.statusCode, 200);
            assert.deepEqual(listMetadata(res.payload), {
                range: RANGE,
                page: current.page,
                perPage: PAGINATION_PAGE_SIZE,
                total: 123,
                pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                sortBy: 'pieces',
                grandValue: 2000,
            });
            assert.equal(res.payload.rows.length, 1);
            assert.equal(res.payload.rows[0].name, 'Alice');
            assert.equal(res.payload.rows[0].emp_code, '123');
            assert.deepEqual(res.payload.rows[0].currentBranch, {
                code: 'BR7',
                name: 'Branch Seven',
                lastSaleDate: RANGE.to, basis:'latest_observed_sale_in_selected_range',
            });
            assert.deepEqual(res.payload.rows[0].byCategory, [
                { slug: 'gold-plain', value: 1000, pieces: 10, pct: 100 },
                { slug: 'diamond-jewellery', value: 0, pieces: 0, pct: 0 },
                { slug: 'pjws', value: 0, pieces: 0, pct: 0 },
                { slug: 'others', value: 0, pieces: 0, pct: 0 },
            ]);

            const baseParams = [RANGE.from, RANGE.to, 'gold-plain', [7, 8], [7], '%Alice%'];
            const countCall = calls.find(({ sql }) => /SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i.test(sql));
            const grandCall = calls.find(({ sql }) => /AS grand/i.test(sql));
            const dataCall = calls.find(({ sql }) => /AS group_key/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            const branchCall = calls.find(({ sql }) => /SELECT DISTINCT ON/i.test(sql));
            const mixCall = calls.find(({ sql }) => /AS cat/i.test(sql) && /GROUP BY 1, 2/i.test(sql));

            assert.deepEqual(countCall.params, baseParams);
            assert.deepEqual(grandCall.params, baseParams);
            assert.deepEqual(dataCall.params, [...baseParams, PAGINATION_PAGE_SIZE, current.offset]);
            assert.deepEqual(branchCall.params, [...baseParams, ['E:123']]);
            assert.deepEqual(mixCall.params, [...baseParams, ['E:123']]);
        }
    } finally {
        pool.query = originalQuery;
        restoreConnection();
    }
});

test('sales branch list fixes page sizes at the fixed PAGINATION_PAGE_SIZE while roster rows, category scope, sort, mix and normalized cache remain intact',async()=>{
    const originalQuery=pool.query,calls=[];
    const roster=Array.from({length:123},(_,index)=>({id:index+7,code:'BR'+String(index+7).padStart(3,'0'),name:'Branch '+(index+7),active_since:'2020-01-01'}));
    const ids=roster.map(row=>row.id),manager={role:'manager',branch_ids:ids};
    const restoreConnection=stubReportingConnection(pool,roster);clearCache();
    pool.query=async(sql,params=[])=>{
        calls.push({sql,params});
        if(sql.includes('GROUPING SETS'))return {rows:[
            {all_branches:1,value:1000,pieces:10,bills:2},
            {all_branches:0,branch_id:7,value:1000,pieces:10,bills:2,net_weight:5,dmd_carat:2,discount:0}]};
        if(sql.includes('AS cat'))return {rows:[{branch_id:7,cat:'diamond-jewellery',value:1000,pieces:10}]};
        throw new Error('Unexpected roster query: '+sql);
    };
    try{
        const seenKeys=[];
        for(const current of PAGE_CASES){
            calls.length=0;
            const request={user:manager,query:queryFor(current,{cat:'diamond',q:' Branch ',sortBy:'avg_ticket',withMix:'1'})};
            const res=responseHarness();await getBranchesList(request,res);
            assert.equal(res.statusCode,200);
            assert.deepEqual(listMetadata(res.payload),{range:RANGE,page:current.page,perPage:PAGINATION_PAGE_SIZE,total:123,pages:Math.ceil(123/PAGINATION_PAGE_SIZE),sortBy:'avg_ticket',grandValue:1000});
            const expectedRows=Math.max(0,Math.min(PAGINATION_PAGE_SIZE,123-current.offset));
            assert.equal(res.payload.rows.length,expectedRows);
            if(expectedRows)assert.equal(res.payload.rows[0].key,roster[current.offset].code);
            seenKeys.push(...res.payload.rows.map(row=>row.key));
            if(current.page===1){
                assert.equal(res.payload.rows[0].value,1000);
                assert.equal(res.payload.rows[0].byCategory.find(row=>row.slug==='diamond-jewellery').value,1000);
                assert.equal(res.payload.rows[1].coverageState,'missing');assert.equal(res.payload.rows[1].value,null);
            }
            const dataCall=calls.find(call=>call.sql.includes('GROUPING SETS'));
            assert.deepEqual(dataCall.params,[RANGE.from,RANGE.to,'diamond-jewellery',ids,ids]);
            assert.match(dataCall.sql,/core\.v_active_branches/);
            assert.match(dataCall.sql,/unique_bill_id/);
            if(current.page===2){
                const count=calls.length,cached=responseHarness();
                await getBranchesList({...request,query:{...request.query,perPage:'200'}},cached);
                assert.equal(cached.payload.perPage,PAGINATION_PAGE_SIZE);assert.equal(calls.length,count);
            }
        }
        /* Pages 1..4 concatenate to the roster in order with no duplicates; any page past the end is empty. */
        assert.deepEqual(seenKeys,roster.slice(0,Math.min(roster.length,PAGE_CASES.length*PAGINATION_PAGE_SIZE)).map(row=>row.code));
    }finally{clearCache();pool.query=originalQuery;restoreConnection();}
});

test('sales showrooms-range fixes omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE while preserving search, sort, scope, totals, offsets, and cache normalization', async () => {
    const originalQuery = pool.query;
    const restoreConnection=stubReportingConnection(pool,paginationRoster);
    const calls = [];
    clearCache();

    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });

        if (/SELECT \*/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
            return { rows: [] };
        }
        if (/authorized network/.test(sql)) {
            return { rows: [{ total: 150, total_value: 2000, total_bills: 20, total_pieces: 40,
                observed_showrooms: 140, eligible_showrooms: 145, missing_showrooms: 5,
                registered_showrooms: 3, not_open_showrooms: 2 }] };
        }
        if (/COUNT\(\*\)::int\s+AS total/i.test(sql)) {
            return {
                rows: [{
                    total: 123,
                    total_value: 1500,
                    total_bills: 12,
                    total_pieces: 30,
                }],
            };
        }
        if (/FROM per_branch/i.test(sql) && /AS total_value/i.test(sql)) {
            return {
                rows: [{
                    total_value: 2000,
                    total_bills: 20,
                    total_pieces: 40,
                }],
            };
        }

        throw new Error(`Unexpected SQL in showroom-range pagination test: ${sql}`);
    };

    try {
        for (const current of PAGE_CASES) {
            calls.length = 0;
            const request = {
                user: MANAGER,
                query: queryFor(current, {
                    q: ' BR ',
                    sortBy: 'pieces_desc',
                }),
            };
            const res = responseHarness();

            await getShowroomsByRange(request, res);

            assert.equal(res.statusCode, 200);
            assert.deepEqual(res.payload, {
                range: RANGE,
                total: 123,
                page: current.page,
                perPage: PAGINATION_PAGE_SIZE,
                pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                rangeTotal: { value: 2000, bills: 20, pieces: 40 },
                filteredTotal: { value: 1500, bills: 12, pieces: 30 },
                coverage: { basis: 'observed_records', completeness: 'unverified', showrooms: 150,
                    observedShowrooms: 140, eligibleShowrooms: 145, missingShowrooms: 5,
                    registeredShowrooms: 3, notOpenShowrooms: 2 },
                rows: [],
                metadata: { source: 'sales.v_transactions', readConsistency: 'repeatable_read_request',
                    billIdentity: 'fy/branch_id/invoice_no', monetaryBasis: 'signed_source_line_amount', monetaryUnit: 'INR',
                    unknownAmounts: 'any_unknown_line_amount_makes_the_aggregate_unknown', completeness: 'unverified' },
            });

            const searchedCall = calls.find(({ sql }) => /COUNT\(\*\)::int\s+AS total/i.test(sql));
            const grandCall = calls.find(({ sql }) => /authorized network/.test(sql));
            const dataCall = calls.find(({ sql }) => /SELECT \*/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));

            assert.deepEqual(searchedCall.params, [RANGE.from, RANGE.to, [7, 8], [7, 8], '%BR%']);
            assert.deepEqual(grandCall.params, [RANGE.from, RANGE.to, [7, 8], [7, 8]]);
            assert.deepEqual(dataCall.params, [RANGE.from, RANGE.to, [7, 8], [7, 8], '%BR%', PAGINATION_PAGE_SIZE, current.offset]);
            assert.match(dataCall.sql, /ORDER BY pieces DESC NULLS LAST, value DESC NULLS LAST/i);

            if (current.page === 2) {
                const queryCount = calls.length;
                const cachedRes = responseHarness();
                await getShowroomsByRange({
                    ...request,
                    query: { ...request.query, perPage: '200' },
                }, cachedRes);
                assert.equal(cachedRes.payload.perPage, PAGINATION_PAGE_SIZE);
                assert.equal(calls.length, queryCount);
            }
        }
    } finally {
        clearCache();
        pool.query = originalQuery;
        restoreConnection();
    }
});
