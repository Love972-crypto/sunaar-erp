const p=$json.body;
const keys=['schema','event_id','event_type','occurred_at','pipeline','branch_id','branch_code','state','counts','oldest_pending_date','error_codes'];
const names=['pending','retry','source_blocked','expired_leases','observed_partial','verified','snapshot_verified','pending_overdue'];
const optionalNames=['recent_attempt_overdue'];
const count=x=>Number.isSafeInteger(x)&&x>=0&&x<=1000000000;
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const iso=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
const day=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
const valid=obj(p)&&JSON.stringify(p).length<=4096&&Object.keys(p).length===keys.length&&keys.every(k=>Object.hasOwn(p,k))
&&p.schema==='sunaar.report-sync-alert.v1'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(p.event_id)
&&['problem','recovery'].includes(p.event_type)&&['sales','kitty'].includes(p.pipeline)&&iso(p.occurred_at)&&Date.parse(p.occurred_at)<=Date.now()+300000
&&Number.isSafeInteger(p.branch_id)&&p.branch_id>0&&typeof p.branch_code==='string'&&/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(p.branch_code)
&&p.state===(p.event_type==='problem'?'degraded':'recovered')&&obj(p.counts)
&&Object.keys(p.counts).every(n=>names.includes(n)||optionalNames.includes(n))
&&names.every(n=>Object.hasOwn(p.counts,n)&&count(p.counts[n]))
&&optionalNames.every(n=>!Object.hasOwn(p.counts,n)||count(p.counts[n]))
&&(p.oldest_pending_date===null||day(p.oldest_pending_date))&&Array.isArray(p.error_codes)&&p.error_codes.length<=8
&&p.error_codes.every(c=>typeof c==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(c));
if(!valid)return {json:{statusCode:400,response:{accepted:false,code:'INVALID_ALERT_PAYLOAD'}}};
const memo=$getWorkflowStaticData('global');
const now=Date.now();
memo.events=(Array.isArray(memo.events)?memo.events:[]).filter(x=>Array.isArray(x)&&typeof x[0]==='string'&&Number.isFinite(x[1])&&x[1]>now-90*86400000).slice(-2047);
const duplicate=memo.events.some(x=>x[0]===p.event_id);
if(!duplicate)memo.events.push([p.event_id,now]);
return {json:{statusCode:200,response:{accepted:true,event_id:p.event_id,duplicate},event:p,received_at:new Date(now).toISOString(),duplicate}};
