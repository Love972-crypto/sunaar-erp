import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import {
    getBillHealth, getInsights, getGepIssued,
    getTransactions,
} from '../src/controllers/payments.controller.js';
import { ensureSchema as ensurePaymentsSchema } from '../src/services/paymentsStorage.service.js';

const responseHarness = () => {
    const state = { status: 200, body: null };
    const res = {
        status(code) {
            state.status = code;
            return res;
        },
        json(body) {
            state.body = body;
            return body;
        },
    };
    return { res, state };
};

const fixedPageCases = [
    { page: 1, perPage: undefined, offset: 0 },
    { page: 2, perPage: 10, offset: 1 * PAGINATION_PAGE_SIZE },
    { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
    { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
];

const initialConnect = pool.connect;
after(() => { pool.connect = initialConnect; });
before(async () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    pool.query = async (sql) => {
        if (/SELECT 1 FROM payments\.system_flags/i.test(sql)) {
            return { rows: [{ exists: 1 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    };
    pool.connect = async () => ({
        query: async () => ({ rows: [], rowCount: 0 }),
        release() {},
    });
    try {
        await ensurePaymentsSchema();
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
    pool.connect = async () => ({ query: (sql, params) => /^(BEGIN|COMMIT|ROLLBACK)/.test(sql) ? Promise.resolve({rows:[]}) : pool.query(sql, params), release() {} });
});

test('payments transactions fix omitted, 10, 50, and 200 page-size requests at the fixed PAGINATION_PAGE_SIZE', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const from = '2026-07-01';
    const to = '2026-07-22';
    const row = {
        date: '2026-07-22',
        branch_code: 'CHK',
        invoice_no: 'INV-001',
        cash: 100,
        upi: 25,
        gep: 0,
        view_amount: 125,
    };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT id, code, name, active_since[\s\S]+FROM core\.v_active_branches/.test(sql)) return { rows: [{id:7,code:'CHK',name:'Check',active_since:'2020-01-01'}, {id:9,code:'OTHER',name:'Other',active_since:'2020-01-01'}] };
            if (/SELECT COUNT\(\*\)::int AS total[\s\S]+FROM payments\.v_collections/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/SELECT invoice_date::text[\s\S]+FROM payments\.v_collections/i.test(sql)) {
                return { rows: [row], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL in payments transaction pagination test: ${sql}`);
        };

        for (const expected of fixedPageCases) {
            calls.length = 0;
            const query = {
                view: 'gep',
                from,
                to,
                page: String(expected.page),
                q: ' vip ',
                branchCode: ' chk ',
            };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getTransactions({
                user: { role: 'branch_manager', branch_ids: [7, 9] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                view: 'gep',
                range: { from, to },
                selection: { branchCodes: ['CHK'], valid: true },
                metadata: { readConsistency: 'repeatable_read_request', rowIdentity: 'invoice_date/source_code/doc_id', grain: 'voucher_source_record' },
                total: 123,
                page: expected.page,
                perPage: PAGINATION_PAGE_SIZE,
                rows: [row],
            });

            const countCall = calls.find(({ sql }) =>
                /SELECT COUNT\(\*\)::int AS total[\s\S]+FROM payments\.v_collections/i.test(sql));
            const dataCall = calls.find(({ sql }) =>
                /SELECT invoice_date::text[\s\S]+FROM payments\.v_collections/i.test(sql));
            const filterParams = [from, to, 'CHK', [7], '%VIP%'];
            assert.deepEqual(countCall.params, filterParams);
            assert.deepEqual(dataCall.params, filterParams);
            assert.match(dataCall.sql, new RegExp(`LIMIT ${PAGINATION_PAGE_SIZE} OFFSET ${expected.offset}`));
            assert.match(dataCall.sql, /_branch_id = ANY\(\$4::int\[\]\)/);
            assert.match(dataCall.sql, /COALESCE\(gep, 0\)\s+<> 0/);
            assert.match(dataCall.sql, /AS cash/);
            assert.match(dataCall.sql, /AS upi/);
            assert.match(dataCall.sql, /AS gep/);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('payments bill-health fixes page size while preserving scope, status filters, and summary KPIs', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const from = '2026-07-01';
    const to = '2026-07-22';
    const summary = [
        { match_status: 'MATCH', bills: 100, sale_net_value: 5000, pay_net_value: 5000 },
        { match_status: 'DIFF_OTHER', bills: 23, sale_net_value: 1250, pay_net_value: 1200 },
    ];
    const row = {
        branch_code: 'CHK',
        invoice_no: 'INV-001',
        unique_bill_id: '2026/7/INV-001',
        match_status: 'DIFF_OTHER',
        sale_net_value: 1250,
        pay_net_value: 1200,
    };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT id, code, name, active_since[\s\S]+FROM core\.v_active_branches/.test(sql)) return { rows: [{id:7,code:'CHK',name:'Check',active_since:'2020-01-01'}, {id:9,code:'OTHER',name:'Other',active_since:'2020-01-01'}] };
            if (/SELECT match_status,[\s\S]+GROUP BY match_status/i.test(sql)) {
                return { rows: summary, rowCount: summary.length };
            }
            if (/SELECT branch_code,[\s\S]+LIMIT \d+ OFFSET \d+/i.test(sql)) {
                return { rows: [row], rowCount: 1 };
            }
            if (/SELECT COUNT\(\*\)::int AS total[\s\S]+FROM per_bill/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL in payments bill-health pagination test: ${sql}`);
        };

        for (const expected of fixedPageCases) {
            calls.length = 0;
            const query = {
                from,
                to,
                status: 'DIFF_OTHER',
                page: String(expected.page),
                q: ' invoice ',
                branchCode: ' chk ',
            };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getBillHealth({
                user: { role: 'branch_manager', branch_ids: [7, 9] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                range: { from, to },
                branchCode: 'CHK',
                status: 'DIFF_OTHER',
                summary,
                total: 123,
                page: expected.page,
                perPage: PAGINATION_PAGE_SIZE,
                rows: [row],
                selection: { branchCodes: ['CHK'], valid: true },
                metadata: { readConsistency: 'repeatable_read_request', differenceSign: 'sales_minus_payments', billIdentity: 'fy/branch_id/invoice_no', completeness: 'unverified', summaryScope: 'selected_showrooms_and_dates_before_search_and_status' },
            });

            const summaryCall = calls.find(({ sql }) =>
                /SELECT match_status,[\s\S]+GROUP BY match_status/i.test(sql));
            const dataCall = calls.find(({ sql }) =>
                /SELECT branch_code,[\s\S]+LIMIT \d+ OFFSET \d+/i.test(sql));
            const countCall = calls.find(({ sql }) =>
                /SELECT COUNT\(\*\)::int AS total[\s\S]+FROM per_bill/i.test(sql));
            const scopeParams = [from, to, [7]];
            const filteredParams = [...scopeParams, '%INVOICE%'];
            assert.deepEqual(summaryCall.params, scopeParams);
            assert.deepEqual(dataCall.params, filteredParams);
            assert.deepEqual(countCall.params, filteredParams);
            assert.match(dataCall.sql, new RegExp(`LIMIT ${PAGINATION_PAGE_SIZE} OFFSET ${expected.offset}`));
            assert.match(dataCall.sql, /s\._branch_id = ANY\(\$3::int\[\]\)/);
            assert.match(dataCall.sql, /p\._branch_id = ANY\(\$3::int\[\]\)/);
            assert.match(dataCall.sql, /WHERE match_status = 'DIFF_OTHER'/);
            assert.doesNotMatch(summaryCall.sql, /\bLIMIT\b|\bOFFSET\b/);
        }
    } finally {
        pool.query = originalQuery;
    }
});


test('payment controllers reject impossible/reversed dates and malformed scope before database/provider work', async () => {
    const originalQuery = pool.query;
    const originalError = console.error;
    let calls = 0;
    pool.query = async () => { calls += 1; throw new Error('Database must not be called'); };
    console.error = () => {};
    try {
        for (const controller of [getInsights,getTransactions,getBillHealth,getGepIssued]) {
            for (const query of [
                {from:'2026-02-30',to:'2026-03-01'}, {from:'2026-09-02',to:'2026-09-01'},
                {from:{invalid:true},to:'2026-09-01'}, {from:'2026-09-01',to:'2026-09-02',branchCodes:{invalid:true}},
            ]) {
                const {res,state} = responseHarness();
                await controller({user:{role:'admin'},query},res);
                assert.equal(state.status,400);
            }
        }
        assert.equal(calls,0);
    } finally {pool.query=originalQuery;console.error=originalError;}
});

test('failed showroom health aggregation fails the request with a safe retry message', async () => {
    const originalQuery = pool.query;
    const originalError = console.error;
    pool.query = async sql => {
        if (/SELECT id, code, name, active_since/.test(sql)) return {rows:[{id:7,code:'CHK',name:'Check',active_since:'2020-01-01'}]};
        if (/FROM per_bill GROUP BY branch_id/.test(sql)) throw new Error('private-schema host-password fixture');
        return {rows:[]};
    };
    console.error = () => {};
    try {
        const {res,state}=responseHarness();
        await getInsights({user:{role:'admin'},query:{from:'2026-09-01',to:'2026-09-02'}},res);
        assert.equal(state.status,500);
        assert.deepEqual(state.body,{message:'Payments report is unavailable. Try again.'});
    } finally {pool.query=originalQuery;console.error=originalError;}
});


test('payment read snapshots commit successful reads and roll back/release failures', async () => {
    const originalConnect=pool.connect;
    const originalError=console.error;
    console.error=()=>{};
    try {
        for (const failed of [false,true]) {
            const commands=[];let released=0;
            pool.connect=async()=>({query:async sql=>{
                commands.push(sql);
                if (/SELECT id, code, name, active_since/.test(sql)) return {rows:[{id:7,code:'CHK',active_since:'2020-01-01'}]};
                if (failed && /SELECT COUNT/.test(sql)) throw new Error('synthetic read failure');
                if (/SELECT COUNT/.test(sql)) return {rows:[{total:0}]};
                return {rows:[]};
            },release(){released++;}});
            const {res,state}=responseHarness();
            await getTransactions({user:{role:'admin'},query:{from:'2026-09-01',to:'2026-09-02'}},res);
            assert.equal(state.status,failed?500:200);
            assert.equal(commands[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
            assert.equal(commands.at(-1),failed?'ROLLBACK':'COMMIT');
            assert.equal(released,1);
        }
    } finally {pool.connect=originalConnect;console.error=originalError;}
});
