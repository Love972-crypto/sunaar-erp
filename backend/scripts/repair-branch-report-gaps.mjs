/* Operator recovery, never a test or a scheduled sync.
 * Collect reads source reports and PostgreSQL; dry-run reads only. Apply adds
 * missing, independently reconciled observations for one active showroom.
 * It never replaces a month, deletes rows, runs migrations or updates existing
 * business values. A source warning remains partial, never certified success.
 *
 * From backend/ (loads its .env deliberately):
 * node scripts/repair-branch-report-gaps.mjs --collect --branch CODE --month YYYY-MM --output ABSOLUTE.json
 * node scripts/repair-branch-report-gaps.mjs --input ABSOLUTE.json --branch CODE --month YYYY-MM
 * node scripts/repair-branch-report-gaps.mjs --input ABSOLUTE.json --branch CODE --month YYYY-MM --apply --accept-partial-observations
 */
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import sql from 'mssql';
import { pool } from '../src/config/db.js';
import { executeCompleteReport } from '../src/lib/reportSourceGuard.js';
import { assertReportRecordset } from '../src/utils/reportResult.js';
import { computePeriodWindows, stitchKittyRows } from '../src/services/kitty.service.js';
import { normaliseBranchCode, DEFAULT_CUTOFF } from '../src/services/kittyStorage.service.js';

const args = process.argv.slice(2);
const option = (key) => args[args.indexOf(key) + 1];
const has = (key) => args.includes(key);
const branch = has('--branch') ? option('--branch').trim().toUpperCase() : '';
const month = has('--month') ? option('--month') : '';
const input = has('--input') ? option('--input') : null;
const output = has('--output') ? option('--output') : null;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const pick = (row, key) => row[Object.keys(row).find((name) => name.toLowerCase() === key.toLowerCase())];
const dmy = (ymd) => `${ymd.slice(8,10)}/${ymd.slice(5,7)}/${ymd.slice(0,4)}`;
const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const print = (value) => console.log(JSON.stringify(value));

/** Independently reconcile every source RSO/scheme, not only the grand total.
 * A window with no observed rows stays absent; it is never written as zero. */
export const validateRecoveryEvidence = (stage) => {
    const metricNames = ['NEWACC','NEWVALUE','PREACC','PREVALUE'];
    const aggregate = (rows) => {
        const totals = new Map();
        for (const row of rows) {
            const columns = new Map();
            for (const [key,value] of Object.entries(row.raw_row || {})) {
                const match = /^(.*?)[ _]*(NEWACC|NEWVALUE|PREACC|PREVALUE)$/i.exec(key);
                if (!match) continue;
                const scheme = match[1].trim();
                const metrics = columns.get(scheme) || new Set();
                metrics.add(match[2].toUpperCase()); columns.set(scheme,metrics);
                if (value == null || (typeof value==='string' && !value.trim()) || !Number.isFinite(Number(value)))
                    throw new Error('Source contains an unknown or invalid Kitty metric.');
            }
            if (!columns.size || [...columns.values()].some(metrics=>metricNames.some(metric=>!metrics.has(metric))))
                throw new Error('Source does not contain all four metrics for each Kitty scheme.');
            const rebuilt = stitchKittyRows([row.raw_row],{default:stage.scope.cutoff,perScheme:{}}).serviceRows[0];
            if (JSON.stringify(rebuilt)!==JSON.stringify(row)) throw new Error('Stitched Kitty observation differs from its raw source.');
            for (const [scheme,values] of Object.entries(row.schemes)) for (const metric of metricNames) {
                const field = {NEWACC:'new_acc',NEWVALUE:'new_value',PREACC:'pre_acc',PREVALUE:'pre_value'}[metric];
                const key = JSON.stringify([row.store_code,row.rso_name_raw,scheme,metric]);
                const value = metric.endsWith('VALUE') ? Math.round(values[field]*100) : values[field];
                totals.set(key,(totals.get(key)||0)+value);
            }
        }
        return JSON.stringify([...totals].filter(([,value])=>value!==0).sort(([a],[b])=>a.localeCompare(b)));
    };
    const monthly = aggregate(stage.kittyMonth);
    for (const kind of ['day', ...(stage.scope.periods>1?['period']:[])]) {
        if (aggregate(stage.windows.filter(w=>w.kind===kind).flatMap(w=>w.serviceRows))!==monthly)
            throw new Error(`Kitty ${kind} observations do not reconcile by RSO, scheme and metric.`);
    }
    const canonical = (rows) => rows.map(r=>JSON.stringify(Object.keys(r).sort().map(k=>[k,r[k]]))).sort();
    if (!stage.salesConfirmation || JSON.stringify(canonical(stage.salesRows))!==JSON.stringify(canonical(stage.salesConfirmation)))
        throw new Error('Sales observations require an identical independent source pull.');
    return true;
};

const configAndScope = async () => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const b = (await client.query(`SELECT id, code, active_since::text AS active_since FROM core.v_active_branches
            WHERE is_active = TRUE AND sells = TRUE AND code = $1`, [branch])).rows[0];
        if (!b?.active_since) throw new Error('Recovery requires an active trading showroom from the roster.');
        const cutoffRows = (await client.query(`SELECT scheme_name,prematured_inst_no FROM kitty.scheme_cutoffs
            WHERE period_month=$1::date ORDER BY scheme_name`, [`${month}-01`])).rows;
        // This bounded operator supports the established single-cutoff month.
        // A configured per-scheme cutoff needs its own source evidence, never
        // a fallback to the default report's PRE columns.
        if (cutoffRows.some((r) => r.scheme_name !== '*')) throw new Error('Per-scheme cutoffs require a separate reviewed recovery.');
        const cutoff = Number(cutoffRows.find((r) => r.scheme_name === '*')?.prematured_inst_no ?? DEFAULT_CUTOFF);
        const periods = Number((await client.query(`SELECT s.kitty_periods_count AS k
            FROM targets.incentive_settings s JOIN targets.schemes sc ON sc.id=s.scheme_id
            WHERE sc.period_month=$1::date`, [`${month}-01`])).rows[0]?.k ?? 1);
        return { branch: b, cutoff, periods };
    } finally { await client.query('ROLLBACK').catch(() => {}); client.release(); }
};

const collect = async (scope) => {
    const last = new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5,7)), 0)).toISOString().slice(0,10);
    if (last >= today) throw new Error('Recovery collection requires a closed calendar month.');
    const first = `${month}-01` < scope.branch.active_since ? scope.branch.active_since : `${month}-01`;
    if (first > last) throw new Error('Showroom was not trading in the requested month.');
    const stage = has('--resume') ? JSON.parse(await fs.readFile(output,'utf8'))
        : { version: 1, branch, month, createdAt: new Date().toISOString(), scope,
            complete: false, salesRows: [], kittyMonth: [], windows: [], reports: [] };
    if (stage.version!==1 || stage.branch!==branch || stage.month!==month
        || JSON.stringify(stage.scope)!==JSON.stringify(scope)) throw new Error('Resume stage does not match current showroom configuration.');
    stage.complete = false;
    const source = new sql.ConnectionPool({ server:process.env.SQL_SERVER,database:process.env.SQL_DATABASE,
        user:process.env.SQL_USER,password:process.env.SQL_PASSWORD,port:Number(process.env.SQL_PORT||1433),
        connectionTimeout:15000,requestTimeout:180000,pool:{max:1,min:0},
        options:{encrypt:process.env.SQL_ENCRYPT==='true',trustServerCertificate:process.env.SQL_TRUST_CERT!=='false',readOnlyIntent:true} });
    const save = () => fs.writeFile(output, JSON.stringify(stage), { mode: 0o600 });
    const stitchObserved = (rows) => rows.length
        ? stitchKittyRows(rows, {default:scope.cutoff,perScheme:{}}).serviceRows : [];
    const fetchRows = async (kind, from, to) => {
        const request = source.request();
        const isSales = kind.startsWith('sales');
        if (isSales) request.input('DateFrom',sql.VarChar(20),dmy(from)).input('DateTo',sql.VarChar(20),dmy(to));
        else request.input('FromDateInpuT',sql.VarChar(20),dmy(from)).input('ToDateInput',sql.VarChar(20),dmy(to)).input('PreMaturedINSTNO',sql.Int,scope.cutoff);
        let result, warnings = [];
        try { result = await executeCompleteReport(request, isSales?'SP_GetTagWiseSaleDetailsHo':'SP_RSO-Wise-New-AND-PreMatured-Reports_HO'); }
        catch (error) {
            if (error.code !== 'SOURCE_REPORT_INCOMPLETE' || error.reason !== 'source-warning' || !error.partialResult) throw error;
            result = error.partialResult; warnings = error.warnings;
        }
        assertReportRecordset(result);
        const rows = result.recordset.filter((row) => isSales
            ? String(pick(row,'CODE')??'').trim().toUpperCase() === branch
            : normaliseBranchCode(pick(row,'BO_CODE')) === branch && String(pick(row,'RSO_NAME')??'').trim());
        stage.reports.push({kind,from,to,observedRows:rows.length,partial:warnings.length>0,warnings});
        print({step:'source-observed',kind,from,to,rows:rows.length,partial:warnings.length>0});
        return rows;
    };
    try {
        await source.connect();
        if (!stage.salesRows.length) stage.salesRows = await fetchRows('sales', first, last);
        if (!stage.salesRows.length) throw new Error('No sales observations for selected showroom; nothing authorized for repair.');
        if (!stage.kittyMonth.length) stage.kittyMonth = stitchObserved(await fetchRows('kitty-month', first, last));
        if (!stage.kittyMonth.length) throw new Error('No Kitty month observations to reconcile against.');
        await save();
        if (scope.periods > 1) for (const period of computePeriodWindows(month,scope.periods)) {
            if (period.end < first) continue;
            if (stage.windows.some(w=>w.kind==='period' && w.no===period.no && w.start===period.start && w.end===period.end)) continue;
            const from = period.start < first ? first : period.start;
            const serviceRows = stitchObserved(await fetchRows('kitty-period',from,period.end));
            stage.windows.push({kind:'period',no:period.no,start:period.start,end:period.end,serviceRows});
            await save();
        }
        for (let day = first; day <= last; day = new Date(Date.parse(`${day}T00:00:00Z`)+86400000).toISOString().slice(0,10)) {
            if (stage.windows.some(w=>w.kind==='day' && w.start===day && w.end===day)) continue;
            const serviceRows = stitchObserved(await fetchRows('kitty-day',day,day));
            stage.windows.push({kind:'day',no:-Number(day.slice(8)),start:day,end:day,serviceRows});
            await save();
        }
        const totals = (rows) => rows.reduce((sum,row) => ({accounts:sum.accounts+row.new_acc_total,
            valueCents:sum.valueCents+Math.round(row.new_value_total*100)}),{accounts:0,valueCents:0});
        const monthTotals = totals(stage.kittyMonth);
        const dayTotals = totals(stage.windows.filter(w=>w.kind==='day').flatMap(w=>w.serviceRows));
        const periodTotals = totals(stage.windows.filter(w=>w.kind==='period').flatMap(w=>w.serviceRows));
        if (JSON.stringify(monthTotals)!==JSON.stringify(dayTotals)
            || (scope.periods>1 && JSON.stringify(monthTotals)!==JSON.stringify(periodTotals))) {
            throw new Error('Kitty month, period and day source observations do not reconcile; apply is blocked.');
        }
        // Repeat the sales pull: identical unique source records must be seen
        // twice, since a failed linked server can make each response differ.
        const repeated = await fetchRows('sales-confirm', first,last);
        stage.salesConfirmation = repeated;
        const canonical = (rows) => rows.map(r=>JSON.stringify(Object.keys(r).sort().map(k=>[k,r[k]]))).sort();
        if (JSON.stringify(canonical(stage.salesRows))!==JSON.stringify(canonical(repeated))) throw new Error('Sales source observations changed between pulls; apply is blocked.');
        stage.reconciliation = {monthTotals,dayTotals,periodTotals,salesRows:stage.salesRows.length};
        validateRecoveryEvidence(stage);
        stage.complete = true;
        stage.payloadHash = digest({scope:stage.scope,salesRows:stage.salesRows,windows:stage.windows});
        await save();
        print({step:'collected',branch,month,output,reconciliation:stage.reconciliation,partialReports:stage.reports.filter(r=>r.partial).length});
    } finally { await source.close(); }
};

const run = async () => {
    if (!/^[A-Z0-9_-]{1,20}$/.test(branch) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('--branch and --month YYYY-MM are required.');
    if (has('--collect') === !!input) throw new Error('Choose --collect --output or --input, not both.');
    if (has('--collect') && (!output || !path.isAbsolute(output) || has('--apply'))) throw new Error('Collect requires absolute --output and never accepts --apply.');
    const scope = await configAndScope();
    if (has('--collect')) return collect(scope);
    if (!path.isAbsolute(input)) throw new Error('--input must be absolute.');
    const stage = JSON.parse(await fs.readFile(input,'utf8'));
    if (stage.version!==1 || !stage.complete || stage.branch!==branch || stage.month!==month
        || JSON.stringify(stage.scope)!==JSON.stringify(scope)
        || stage.payloadHash!==digest({scope:stage.scope,salesRows:stage.salesRows,windows:stage.windows})) throw new Error('Stage is incomplete, changed or does not match current showroom configuration.');
    const age = Date.now()-Date.parse(stage.createdAt);
    if (!Number.isFinite(age) || age < -60000 || age > 86400000) throw new Error('Recovery observations are older than one day; collect fresh source evidence.');
    validateRecoveryEvidence(stage);
    if (has('--apply') && stage.reports.some(r=>r.partial) && !has('--accept-partial-observations')) throw new Error('Source reported partial results. Explicit --accept-partial-observations is required for insert-only recovery.');
    const {restoreMissingBranchRows} = await import('../src/services/salesStorage.service.js');
    const {restoreMissingBranchWindows} = await import('../src/services/kittyStorage.service.js');
    const windows = stage.windows.filter(w=>w.serviceRows.length);
    const options = {apply:false,source:'manual-observed-recovery'};
    const salesPlan = await restoreMissingBranchRows(month,branch,stage.salesRows,options);
    const kittyPlan = await restoreMissingBranchWindows(month,branch,windows,options);
    print({step:'sales-dry-run',result:salesPlan});
    print({step:'kitty-dry-run',result:kittyPlan});
    if (!has('--apply')) return;
    if (salesPlan.existingDifferentRows || kittyPlan.conflicts || kittyPlan.windows.some(w=>w.conflicts))
        throw new Error('Existing data differs from source observations; reviewed conflict resolution is required.');
    options.apply = true;
    print({step:'sales-recovery',result:await restoreMissingBranchRows(month,branch,stage.salesRows,options)});
    print({step:'kitty-recovery',result:await restoreMissingBranchWindows(month,branch,windows,options)});
};

if (process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
    run().catch(error=>{print({error:error.message,code:error.code});process.exitCode=1;}).finally(()=>pool.end());
}
