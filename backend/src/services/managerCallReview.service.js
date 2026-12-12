import { createHash } from 'node:crypto';
import { pool } from '../config/db.js';
import { operationalPagination } from '../utils/pagination.js';
import { istDay, updateTask } from './customerWorkflow.service.js';
import { schemeCallbackQueueArm } from './schemeCalling.service.js';
import { contactRestrictedSql } from './contactPrivacy.service.js';
import { missedOccasionRowsSql, reassignMissedOccasionTx } from './missedOccasions.service.js';

export const REVIEW_ROLES = ['branch_manager', 'manager', 'floor_manager'];
const sections = { attendance: 'roster', wishes: 'wishes', callbacks: 'callbacks', overdue: 'overdue' };
const ordering = {
    attendance: 'branch_code,employee_name,id', wishes: 'wished_at DESC,id',
    callbacks: 'due_date,customer_name,source,id', overdue: 'due_date,customer_name,source,id',
};
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function positive(value) {
    if (!/^[1-9]\d{0,8}$/.test(String(value))) fail(400, 'Choose a valid showroom or RSO.');
    return Number(value);
}
function scope(user) {
    if (user?.account_type !== 'employee' || !REVIEW_ROLES.includes(user.role)) fail(403, 'Showroom manager access is required.');
    const now = Date.now();
    if (!Number.isSafeInteger(user.iat) || user.iat <= 0 || user.iat > Math.floor(now / 1000) || istDay(user.iat * 1000) !== istDay(now)) {
        fail(401, 'Sign in today to open the manager view.');
    }
    return (user.branch_ids || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0);
}
async function branchesFor(db, user, branchId) {
    const allowed = scope(user);
    const { rows: branches } = await db.query(`SELECT id,code,name FROM core.v_active_branches
        WHERE is_active AND id=ANY($1::int[]) ORDER BY code,id`, [allowed]);
    const ids = branches.map(b => b.id);
    if (branchId == null || branchId === '') return { branches, ids };
    const selected = positive(branchId);
    if (!ids.includes(selected)) fail(403, 'This showroom is outside your access.');
    return { branches, ids: [selected] };
}
const taskCols = 'id,source,customer_name,employee_name,employee_id,branch_id,branch_code,due_date,kind,state,version,can_reassign';

export async function managerCallReview(user, input = {}) {
    const selected = input.section || 'attendance';
    if (!Object.hasOwn(sections, selected)) fail(400, 'Choose a valid manager view.');
    const { page, limit, offset } = operationalPagination(input);
    const { branches, ids } = await branchesFor(pool, user, input.branchId);
    const today = istDay();
    const zero = { employees: 0, logged_in: 0, present: 0, wishes: 0, callbacks: 0, overdue: 0 };
    const base = { business_date: today, branches, page, page_size: limit };
    if (!ids.length) return { ...base, rows: [], summary: zero, total: 0, total_pages: 0 };
    const scheme = schemeCallbackQueueArm({ user, view: 'scheduled', dayRef: '$1', cycleRef: "date_trunc('month',$1::date)", startIndex: 5, transferDetails: true });
    const { rows: [result] } = await pool.query(`WITH bounds AS (
        SELECT ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata') AS lo,
               (($1::date+1)::timestamp AT TIME ZONE 'Asia/Kolkata') AS hi
    ), showrooms AS (
        SELECT b.id,b.code,b.active_since FROM core.v_active_branches b WHERE b.id=ANY($2::int[]) AND b.is_active
    ), members AS (
        SELECT DISTINCT ON (e.id) e.id,e.full_name AS employee_name,e.emp_code AS employee_code,e.role,
                b.id AS branch_id,b.code AS branch_code,e.last_login_at
          FROM hr.employees e JOIN showrooms b ON b.id=e.branch_id OR b.id=ANY(e.branch_ids)
         WHERE e.is_active AND e.email IS NOT NULL AND e.password_hash IS NOT NULL
         ORDER BY e.id,(b.id=e.branch_id) DESC NULLS LAST,b.code,b.id
    ), audited AS (
        SELECT a.account_id,MIN(a.created_at) AS first_login
          FROM audit.login_audit a JOIN members m ON m.id=a.account_id CROSS JOIN bounds
         WHERE a.account_type='employee' AND a.success AND a.identifier <> 'password_reset'
           AND NOT starts_with(a.identifier,'password_reset:') AND a.created_at>=lo AND a.created_at<hi AND a.created_at<=now()
         GROUP BY a.account_id
    ), roster AS (
        SELECT m.id,m.employee_name,m.employee_code,m.role,m.branch_id,m.branch_code,
               COALESCE(a.first_login, saved.at) AS login_at,
               (a.first_login IS NOT NULL OR saved.at IS NOT NULL) AS present,
               CASE WHEN a.first_login IS NOT NULL THEN 'first_audited_login' WHEN saved.at IS NOT NULL THEN 'latest_saved_login' END AS login_source
          FROM members m CROSS JOIN bounds LEFT JOIN audited a ON a.account_id=m.id
          LEFT JOIN LATERAL (SELECT m.last_login_at AS at WHERE m.last_login_at>=lo AND m.last_login_at<hi AND m.last_login_at<=now()) saved ON true
    ), wishes AS (
        SELECT ce.id::text,c.name AS customer_name,
               COALESCE(wish_call.actor_name, writer.full_name,
                   CASE WHEN ce.updated_at=ce.wished_at THEN ce.wished_by_name END) AS employee_name,
               b.id AS branch_id,b.code AS branch_code,
               ce.wish_file_data IS NOT NULL AS has_attachment,ce.wish_private_link IS NOT NULL AS has_link,
               ce.photo_data IS NOT NULL AS has_photo,ce.wished_at,to_char(ce.celebration_date,'YYYY-MM-DD') AS occasion_date
          FROM crm.celebrations ce JOIN showrooms b ON b.id=ce.branch_id
          JOIN crm.customers c ON c.branch_id=ce.branch_id AND c.cust_id=ce.cust_id CROSS JOIN bounds
          LEFT JOIN LATERAL (
              SELECT log.actor_name FROM crm.customer_tasks t JOIN crm.customer_calls log ON log.task_id=t.id
               WHERE t.workflow='occasion' AND t.source_event_key='occasion:' || ce.branch_id || ':' || ce.cust_id || ':' || to_char(ce.celebration_date,'YYYY-MM-DD')
                 AND log.business_outcome='wished' AND log.attempt_at=ce.wished_at
               ORDER BY log.id LIMIT 1
          ) wish_call ON true
          LEFT JOIN hr.employees writer ON writer.id=ce.wish_evidence_employee_id
         WHERE ce.call_status='wished' AND ce.wished_at>=lo AND ce.wished_at<hi AND ce.wished_at<=now()
    ), tasks AS (
        SELECT t.id::text,'task'::text AS source,c.name AS customer_name,e.full_name AS employee_name,
               t.assigned_employee_id AS employee_id,b.id AS branch_id,b.code AS branch_code,
               to_char(t.due_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS due_date,
               t.workflow AS kind,t.task_state AS state,t.version,t.due_at<lo AS can_reassign
          FROM crm.customer_tasks t JOIN crm.customers c ON c.id=t.customer_id JOIN showrooms b ON b.id=c.branch_id
          LEFT JOIN hr.employees e ON e.id=t.assigned_employee_id CROSS JOIN bounds
         WHERE t.task_state IN ('open','assigned','in_progress','snoozed') AND t.workflow<>'occasion'
           AND NOT ${contactRestrictedSql('c')}
           AND (t.due_at AT TIME ZONE 'Asia/Kolkata')::date>=b.active_since
    ), scheme AS (
        SELECT s.source_id AS id,s.source,s.customer_name,s.owner_name AS employee_name,owner.employee_id,
               s.branch_id,s.branch_code,s.due_date,s.kind,s.state,s.promise_id AS version,
               s.customer_row_id IS NOT NULL AND s.due_date::date<$1::date AS can_reassign
          FROM (${scheme.sql}) s JOIN showrooms b ON b.id=s.branch_id
          LEFT JOIN LATERAL (SELECT min(e.id) AS employee_id FROM hr.employees e
              WHERE e.is_active AND e.role='user' AND b.id=ANY(array_append(e.branch_ids,e.branch_id))
                AND ltrim(substring(e.emp_code FROM '[0-9]+'),'0')=s.rso_emp_code::text HAVING count(*)=1) owner ON true
         WHERE NOT s.contact_restricted AND s.due_date::date>=b.active_since
    ), callbacks AS (
        SELECT ${taskCols} FROM tasks WHERE kind='callback' OR state='snoozed'
        UNION ALL SELECT ${taskCols} FROM scheme
    ), overdue AS (
        SELECT ${taskCols} FROM tasks WHERE can_reassign
        UNION ALL SELECT ${taskCols} FROM scheme WHERE due_date::date<$1::date
        UNION ALL SELECT ${taskCols} FROM (${missedOccasionRowsSql('$2','$1')}) missed
    ), counts AS (
        SELECT (SELECT count(*)::int FROM roster) AS employees,(SELECT count(*)::int FROM roster WHERE present) AS present,
               (SELECT count(*)::int FROM wishes) AS wishes,(SELECT count(*)::int FROM callbacks) AS callbacks,
               (SELECT count(*)::int FROM overdue) AS overdue
    ), items AS (
        SELECT * FROM ${sections[selected]} ORDER BY ${ordering[selected]} LIMIT $3 OFFSET $4
    ) SELECT row_to_json(counts) AS summary,COALESCE((SELECT json_agg(items ORDER BY ${ordering[selected]}) FROM items),'[]'::json) AS rows
      FROM counts`, [today, ids, limit, offset, ...scheme.params]);
    const summary = { ...result.summary, logged_in: result.summary.present };
    const total = selected === 'attendance' ? summary.employees : summary[selected];
    return { ...base, rows: result.rows, summary, total, total_pages: Math.ceil(total / limit) };
}

export async function managerAssignees(user, branchId) {
    const branch = positive(branchId);
    await branchesFor(pool, user, branch);
    const { rows } = await pool.query(`SELECT id,full_name,emp_code FROM hr.employees
        WHERE is_active AND role='user' AND (branch_id=$1 OR $1=ANY(branch_ids)) ORDER BY full_name,id`, [branch]);
    return { rows };
}

export async function managerWish(user, id, part) {
    const branches = scope(user);
    if (!/^[1-9]\d{0,17}$/.test(String(id))) fail(404, 'Wish not found.');
    const fields = part === 'attachment' ? 'ce.wish_file_name AS name, ce.wish_file_type AS type,ce.wish_file_data AS data'
        : part === 'photo' ? "('celebration-' || ce.id || '.webp') AS name,ce.photo_mime AS type,ce.photo_data AS data"
        : 'ce.id::text,ce.call_status,ce.wish_file_name,ce.wish_file_type,ce.wish_private_link,ce.photo_data IS NOT NULL AS has_photo';
    const { rows: [row] } = await pool.query(`SELECT ${fields} FROM crm.celebrations ce
        JOIN core.v_active_branches b ON b.id=ce.branch_id AND b.is_active
        WHERE ce.id=$1 AND ce.branch_id=ANY($2::int[]) AND ce.call_status='wished'`, [id, branches]);
    if (!row || (part && !row.data)) fail(404, 'Wish evidence not found.');
    if (part) return row;
    return { id: row.id, call_status: row.call_status, has_photo: row.has_photo,
        evidence: { fileName: row.wish_file_name, contentType: row.wish_file_type, privateLink: row.wish_private_link } };
}

async function transferSchemePromise(db, { id, employeeId, version, requestKey, user, branchIds, day }) {
    if (!/^[1-9]\d{0,17}$/.test(String(id)) || !/^[1-9]\d{0,17}$/.test(String(version))) fail(400, 'Choose a scheduled scheme callback.');
    const manager = Number(user.sub ?? user.id);
    const fingerprint = createHash('sha256').update(JSON.stringify(['scheme-promise', manager, String(id), String(version), employeeId])).digest('hex');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['crm-request:' + requestKey]);
    const { rows: [account] } = await db.query(`SELECT t.branch_id,c.id AS customer_id FROM crm.scheme_call_tasks t
        JOIN core.v_active_branches b ON b.id=t.branch_id AND b.is_active
        JOIN crm.customers c ON c.branch_id=t.branch_id AND c.cust_id=t.customer_id
        WHERE t.id=$1 AND t.branch_id=ANY($2::int[]) FOR NO KEY UPDATE OF t,c`, [id,branchIds]);
    if (!account) fail(404, 'Scheme callback not found in your showrooms.');
    const { rows: [seen] } = await db.query('SELECT request_fingerprint FROM crm.customer_activity_events WHERE request_key=$1', [requestKey]);
    if (seen) {
        if (seen.request_fingerprint !== fingerprint) fail(409, 'This request was used for another change.');
        return;
    }
    const arm = schemeCallbackQueueArm({ user, view:'overdue', dayRef:'$1', cycleRef:"date_trunc('month',$1::date)", startIndex:3, transferDetails:true });
    const { rows: [promise] } = await db.query(`SELECT s.* FROM (${arm.sql}) s
        JOIN core.v_active_branches b ON b.id=s.branch_id AND b.is_active AND b.active_since<=s.due_date::date
        WHERE s.source_id=$2 AND NOT s.contact_restricted`, [day,String(id),...arm.params]);
    if (!promise || String(promise.promise_id) !== String(version)) fail(409, 'This promise changed. Refresh the manager view.');
    const { rows: [recipient] } = await db.query(`SELECT id FROM hr.employees WHERE id=$1 AND is_active AND role='user'
        AND $2=ANY(array_append(branch_ids,branch_id))
        AND ltrim(substring(emp_code FROM '[0-9]+'),'0') IS DISTINCT FROM $3::text FOR SHARE`, [employeeId,account.branch_id,promise.rso_emp_code]);
    if (!recipient) fail(400, 'Choose a different active RSO in this showroom.');
    const reason = 'Missed scheme callback due ' + promise.due_date;
    const { rows: [task] } = await db.query(`INSERT INTO crm.customer_tasks(customer_id,workflow,source_event_key,reason,
               assigned_employee_id,task_state,due_at,source_type,source_ref) VALUES ($1,'callback',$2,$3,$4,'assigned',now(),'kitty_account',$5)
               ON CONFLICT(workflow,source_event_key) DO NOTHING RETURNING id`,
        [account.customer_id,'scheme-promise:' + promise.promise_id,reason,employeeId,promise.scheme_account_key]);
    if (!task) fail(409, 'This promise already has an assigned callback. Refresh the list.');
    await db.query(`INSERT INTO crm.customer_activity_events(customer_id,task_id,event_type,actor_type,actor_id,actor_name,reason,
        before_state,after_state,request_key,request_fingerprint,result) VALUES($1,$2,'task_created','employee',$3,$4,$5,$6,$7,$8,$9,$10)`,
        [account.customer_id,task.id,manager,user.full_name || null,reason,
         { scheme_task_id:id,scheme_event_id:promise.promise_id,rso_emp_code:promise.rso_emp_code },
         { assigned_employee_id:employeeId,task_state:'assigned' },requestKey,fingerprint,{ task_id:task.id,assigned_employee_id:employeeId }]);
}

export async function reassignManagerCall(user, data = {}) {
    const branchIds = scope(user);
    const employeeId = positive(data.employeeId);
    if (typeof data.requestKey !== 'string' || !/^[a-z0-9_-]{16,100}$/i.test(data.requestKey)) fail(400, 'A request identifier is required.');
    if (data.source === 'task') {
        await updateTask({ user,taskId: data.id, action: 'assign',assigneeId: employeeId,version: data.version,
            reason: 'Manager reassigned overdue call',requestKey: data.requestKey }, { missedRsoAssignment: true });
    } else if (data.source === 'missed_occasion' || data.source === 'scheme_callback') {
        const db = await pool.connect();
        try {
            await db.query('BEGIN');
            const handOff = data.source === 'scheme_callback' ? transferSchemePromise : reassignMissedOccasionTx;
            await handOff(db, { ...data, employeeId, user, branchIds, day: istDay() });
            await db.query('COMMIT');
        } catch (e) { await db.query('ROLLBACK'); throw e; }
        finally { db.release(); }
    } else fail(400, 'Choose a missed occasion or overdue follow-up.');
    return { success: true };
}

