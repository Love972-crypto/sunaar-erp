import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { runReportSyncAlerts, getReportSyncAlertDeliveryStatus } from '../src/services/reportSyncAlerts.service.js';

const disposable = await requireDisposableUrl('REPORT_ALERTS_TEST_URL', /^sunaar_report_alerts_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const env = { REPORT_SYNC_ALERTS_ENABLED: '1', REPORT_SYNC_ALERT_WEBHOOK_URL: 'https://alerts.invalid/private-synthetic' };
const now = new Date('2026-11-01T07:00:00.000Z');
const sent = [];
const success = async (_url, request) => { const payload=JSON.parse(request.body); sent.push(payload); return new Response(JSON.stringify({accepted:true,event_id:payload.event_id})); };
const run = extra => runReportSyncAlerts({ db: pool, env, now, fetchImpl: success, ...extra });
const state = async () => (await pool.query("SELECT alert_state FROM integrations.sync_checkpoints WHERE pipeline='kitty' AND branch_id=1 AND window_kind='discovery'")).rows[0].alert_state;
before(async () => {
    if (!disposable.enabled) return;
    await pool.query(`CREATE SCHEMA core; CREATE SCHEMA integrations;
        CREATE TABLE core.branches(id int PRIMARY KEY,code text UNIQUE,is_active boolean,sells boolean,active_since date);
        CREATE VIEW core.v_active_branches AS SELECT * FROM core.branches;
        INSERT INTO core.branches VALUES(1,'TST',TRUE,TRUE,'2026-10-01'),(2,'NOTOPEN',TRUE,TRUE,NULL),(3,'NOSALES',TRUE,FALSE,'2026-10-01');`);
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_11_01_report_sync_control.sql', import.meta.url),'utf8'));
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_11_01_report_sync_verified.sql', import.meta.url),'utf8'));
});
beforeEach(async () => {
    if (!disposable.enabled) return;
    sent.length=0;
    await pool.query(`DELETE FROM integrations.sync_jobs; DELETE FROM integrations.sync_checkpoints;
        UPDATE core.branches SET active_since='2026-10-01',code='TST' WHERE id=1;
        INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from)
        SELECT 'kitty',id,'discovery','discovery-v1','2026-10-01' FROM core.branches;
        INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,planned_through)
        SELECT 'kitty',id,'day','fixture','2026-10-01','2026-10-31' FROM core.branches;
        INSERT INTO integrations.sync_jobs(pipeline,branch_id,window_kind,window_start,window_end,config_revision,status,last_error_code)
        SELECT 'kitty',id,'day','2026-10-15','2026-10-15','fixture','source_blocked','SOURCE_CONTRACT_UNAVAILABLE' FROM core.branches;`);
});
after(async () => { await pool.end(); await disposable.close(); });

test('roster eligibility excludes unopened/non-selling branches and delivery is acknowledged persistently', { skip }, async () => {
    const result=await run(); assert.equal(result.scanned,2); assert.equal(result.delivered,1); assert.equal(sent.length,1);
    assert.equal(sent[0].branch_code,'TST'); assert.equal(sent[0].counts.source_blocked,1);
    assert.equal((await state()).pending,undefined);
    assert.equal((await run({now:new Date(+now+3600000)})).delivered,0,'unchanged issue does not send again');
});

test('failed HTTP acknowledgement keeps outbox across restart and retries same UUID only when due', { skip }, async () => {
    const first=await run({fetchImpl:async(_url,request)=>{sent.push(JSON.parse(request.body));return new Response('{}',{status:503});}});
    assert.equal(first.failed,1); const pending=(await state()).pending;
    assert.equal((await run({now:new Date(+now+30000)})).delivered,0);
    assert.equal((await run({now:new Date(+now+60000)})).delivered,1);
    assert.equal(sent[1].event_id,pending.event_id); assert.equal(sent[0].event_id,pending.event_id);
});

test('crash after receiver acknowledgement leaves persisted UUID for at-least-once retry', { skip }, async () => {
    await pool.query(`CREATE FUNCTION integrations.reject_alert_ack() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF OLD.alert_state->'pending' IS NOT NULL AND NEW.alert_state->'pending' IS NULL THEN RAISE EXCEPTION 'synthetic ack commit failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER reject_alert_ack BEFORE UPDATE ON integrations.sync_checkpoints FOR EACH ROW EXECUTE FUNCTION integrations.reject_alert_ack();`);
    try { await assert.rejects(run(),/synthetic ack commit failure/); }
    finally { await pool.query('DROP TRIGGER reject_alert_ack ON integrations.sync_checkpoints; DROP FUNCTION integrations.reject_alert_ack()'); }
    const event=(await state()).pending.event_id; assert.equal(sent[0].event_id,event);
    await run({now:new Date(+now+60000)}); assert.equal(sent[1].event_id,event);
});

test('pending work and partial observations cannot emit a false recovery', { skip }, async () => {
    await run();
    await pool.query("UPDATE integrations.sync_jobs SET status='pending',last_error_code=NULL,created_at=$1 WHERE branch_id=1",[now.toISOString()]);
    await run({now:new Date(+now+60000)}); assert.equal(sent.length,1);
    await pool.query("UPDATE integrations.sync_jobs SET status='observed_partial' WHERE branch_id=1");
    await run({now:new Date(+now+120000)}); assert.equal(sent.length,1);
    await pool.query("UPDATE integrations.sync_jobs SET status='verified',last_verified_proof='{}'::jsonb WHERE branch_id=1");
    await run({now:new Date(+now+180000)}); assert.equal(sent.length,2); assert.equal(sent[1].event_type,'recovery');
});

test('source scope changes retire pending alerts before stale branch code or pre-opening dates can be sent', { skip }, async () => {
    await run({fetchImpl:async()=>new Response('{}',{status:503})});
    await pool.query("UPDATE core.branches SET active_since='2026-10-20',code='RENAMED' WHERE id=1");
    const result=await run({now:new Date(+now+120000)});
    assert.equal(result.delivered,0); assert.equal((await state()).pending,undefined); assert.equal(sent.length,0);
});

test('single session lock prevents overlapping senders without holding a database transaction over HTTP', { skip }, async () => {
    const blocker=await pool.connect();
    try {
        await blocker.query("SELECT pg_advisory_lock(hashtextextended('integrations:report-sync:alerts:v1',0))");
        assert.equal((await run()).state,'already_running'); assert.equal(sent.length,0);
    } finally { await blocker.query("SELECT pg_advisory_unlock(hashtextextended('integrations:report-sync:alerts:v1',0))"); blocker.release(); }
    await run({fetchImpl:async(url,request)=>{
        const activity=await pool.query("SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction'");
        assert.equal(activity.rows[0].n,0); return success(url,request);
    }});
    assert.equal(sent.length,1);
});

test('fresh authoritative source failure alerts before jobs/discovery exist and does not falsely recover during startup', { skip }, async () => {
    await pool.query('DELETE FROM integrations.sync_jobs; DELETE FROM integrations.sync_checkpoints');
    await pool.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,last_discovery_error)
        VALUES('kitty',1,'discovery','report-source-v1','2026-10-01','REPORT_SOURCE_AUTH_FAILED')`);
    const authorityEnv={...env,REPORT_VERIFIED_SYNC_ENABLED:'1'};
    const result=await run({env:authorityEnv}); assert.equal(result.delivered,1);
    assert.deepEqual(sent[0].error_codes,['REPORT_SOURCE_AUTH_FAILED']);
    assert.equal((await state()).delivered_state,'degraded');
    await pool.query("UPDATE integrations.sync_checkpoints SET last_discovery_error=NULL WHERE config_revision='report-source-v1'");
    await run({env:authorityEnv,now:new Date(+now+60000)}); assert.equal(sent.length,1,'capability recovery without financial discovery is not data recovery');
    await pool.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,last_discovery_error)
        VALUES('kitty',1,'discovery','verified-v1','2026-10-01','REPORT_CONFIG_INVALID')`);
    await run({env:authorityEnv,now:new Date(+now+3600000)}); assert.equal(sent.length,2);
    assert.ok(sent[1].error_codes.includes('REPORT_CONFIG_INVALID'));
});

test('delivery diagnostics aggregate eligible canonical outboxes without payloads, duplicate mode rows or writes', { skip }, async () => {
    await run();
    const pending = { occurred_at:'2026-11-01T06:00:00.000Z',event_id:'999094b3-d514-48d5-9f48-04a72b0090e3',branch_code:'TST',secret:'synthetic-must-not-escape' };
    await pool.query(`UPDATE integrations.sync_checkpoints SET alert_state=$1::jsonb
        WHERE pipeline='sales' AND branch_id=1 AND window_kind='discovery' AND config_revision='discovery-v1'`,
    [JSON.stringify({scope_active_since:'2026-10-01',scope_branch_code:'TST',pending,last_delivery_code:'ALERT_DELIVERY_FAILED'})]);
    await pool.query(`UPDATE integrations.sync_checkpoints SET alert_state=alert_state||jsonb_build_object('pending',$1::jsonb)
        WHERE pipeline='kitty' AND branch_id=1 AND window_kind='discovery' AND config_revision='discovery-v1'`,
    [JSON.stringify({...pending,occurred_at:'2026-11-01T06:30:00.000Z'})]);
    await pool.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,alert_state)
        SELECT pipeline,branch_id,window_kind,'verified-v1',baseline_from,alert_state FROM integrations.sync_checkpoints
        WHERE pipeline='kitty' AND branch_id=1 AND window_kind='discovery' AND config_revision='discovery-v1'`);
    await pool.query(`UPDATE integrations.sync_checkpoints c SET alert_state=jsonb_build_object('scope_active_since','2026-10-01','scope_branch_code',b.code,'pending',$1::jsonb,'last_delivery_code','ALERT_DELIVERY_FAILED')
        FROM core.branches b WHERE c.branch_id=b.id AND c.branch_id IN (2,3) AND c.window_kind='discovery'`,[JSON.stringify(pending)]);
    const before=JSON.stringify((await pool.query('SELECT pipeline,branch_id,config_revision,alert_state FROM integrations.sync_checkpoints ORDER BY pipeline,branch_id,config_revision')).rows);
    const result=await getReportSyncAlertDeliveryStatus({db:pool});
    assert.deepEqual(result,{state:'ready',pending:2,failed:1,delivered:1,lastDeliveredAt:now.toISOString(),oldestPendingAt:pending.occurred_at});
    assert.doesNotMatch(JSON.stringify(result),/synthetic|secret|TST|https|event_id|payload/);
    assert.equal(JSON.stringify((await pool.query('SELECT pipeline,branch_id,config_revision,alert_state FROM integrations.sync_checkpoints ORDER BY pipeline,branch_id,config_revision')).rows),before);
    await pool.query("UPDATE core.branches SET active_since='2026-10-20' WHERE id=1");
    assert.deepEqual(await getReportSyncAlertDeliveryStatus({db:pool}),{state:'ready',pending:0,failed:0,delivered:0,lastDeliveredAt:null,oldestPendingAt:null});
});
