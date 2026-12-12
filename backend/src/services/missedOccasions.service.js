import { createHash } from 'node:crypto';
import { occasionOwnerJoin } from './celebrationEvents.service.js';
import { contactRestrictedSql } from './contactPrivacy.service.js';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
export const missedOccasionKeySql = (customer, day) =>
    `'missed-occasion:' || ${customer}::text || ':' || to_char(${day}::date,'YYYY-MM-DD')`;

// Count every outstanding dated register entry, and personal occasions since the ERP
// first knew this customer. Generate years, not a customer × calendar-day cross join.
export function missedOccasionRowsSql(branches, day, customerFilter = '') {
    return `WITH candidates AS (
        SELECT c.id AS customer_id,c.name AS customer_name,c.cust_id,c.branch_id,b.code AS branch_code,
               b.active_since,(c.first_synced_at AT TIME ZONE 'Asia/Kolkata')::date AS known_since,
               c.created_date,COALESCE(c.corrected_birthday,c.birthday) AS birthday,
               COALESCE(c.corrected_anniversary,c.anniversary) AS anniversary,
               occasion_owner.id AS employee_id,occasion_owner.full_name AS employee_name
        FROM crm.customers c JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active
        ${occasionOwnerJoin()}
        WHERE c.branch_id=ANY(${branches}::int[]) AND b.active_since IS NOT NULL
          AND NOT ${contactRestrictedSql('c')} ${customerFilter}
    )
    SELECT c.customer_id::text || '/' || to_char(d.day,'YYYY-MM-DD') AS id,'missed_occasion'::text AS source,
           c.customer_name,c.employee_name,c.employee_id,c.branch_id,c.branch_code,
           to_char(d.day,'YYYY-MM-DD') AS due_date,d.day::timestamp AT TIME ZONE 'Asia/Kolkata' AS due_at,
           'occasion'::text AS kind,COALESCE(ce.call_status,'pending') AS state,c.employee_id AS version,TRUE AS can_reassign
    FROM candidates c CROSS JOIN LATERAL (
        SELECT recorded.celebration_date AS day FROM crm.celebrations recorded
         WHERE recorded.branch_id=c.branch_id AND recorded.cust_id=c.cust_id
           AND recorded.call_status IN ('pending','no_answer') AND recorded.celebration_date<${day}::date
        UNION
        SELECT dated.day FROM generate_series(EXTRACT(YEAR FROM GREATEST(c.known_since,c.active_since))::int,
                                            EXTRACT(YEAR FROM ${day}::date)::int) y(yr)
        CROSS JOIN LATERAL (VALUES (crm.occurrence_on(c.birthday,y.yr)),(crm.occurrence_on(c.anniversary,y.yr))) dated(day)
        WHERE dated.day>=GREATEST(c.known_since,c.created_date,c.active_since) AND dated.day<${day}::date
    ) d
    LEFT JOIN crm.celebrations ce ON ce.branch_id=c.branch_id AND ce.cust_id=c.cust_id AND ce.celebration_date=d.day
    WHERE d.day>=c.active_since AND COALESCE(ce.call_status,'pending') IN ('pending','no_answer')
      AND NOT EXISTS (SELECT 1 FROM crm.customer_tasks t WHERE t.workflow='callback'
                       AND t.source_event_key=${missedOccasionKeySql('c.customer_id','d.day')})`;
}

// Called inside the manager's transaction. Reassignment creates an operational callback,
// keeping the customer master and the original date's separate celebration history intact.
export async function reassignMissedOccasionTx(db, { id, employeeId, version, requestKey, user, branchIds, day }) {
    const match = /^([1-9]\d{0,17})\/(\d{4}-\d{2}-\d{2})$/.exec(String(id));
    if (!match || !Array.isArray(branchIds) || !Number.isSafeInteger(Number(employeeId)) || Number(employeeId)<1)
        fail(400,'Choose a missed occasion and a showroom RSO.');
    const [, customerId, occasionDate] = match;
    const actorId = Number(user.sub ?? user.id);
    const fp = createHash('sha256').update(JSON.stringify(['missed-occasion',actorId,id,Number(employeeId),Number(version)])).digest('hex');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[requestKey]);
    const { rows: [customer] } = await db.query(`SELECT c.branch_id FROM crm.customers c
        JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active
        WHERE c.id=$1 AND c.branch_id=ANY($2::int[]) FOR UPDATE OF c`,[customerId,branchIds]);
    if (!customer) fail(404,'Missed occasion not found in your showrooms.');
    const { rows: [saved] } = await db.query('SELECT request_fingerprint,result FROM crm.customer_activity_events WHERE request_key=$1',[requestKey]);
    if (saved) {
        if (saved.request_fingerprint!==fp) fail(409,'This request was already used for a different change.');
        return { ...saved.result, replayed:true };
    }
    const { rows: [missed] } = await db.query(`SELECT * FROM (${missedOccasionRowsSql('$1','$2','AND c.id=$3')}) m WHERE m.id=$4`,[branchIds,day,customerId,id]);
    if (!missed || Number(version)!==Number(missed.version)) fail(409,'This missed call changed. Refresh the list.');
    if (Number(employeeId)===Number(missed.employee_id)) fail(400,'Choose another showroom RSO.');
    const { rowCount } = await db.query(`SELECT id FROM hr.employees WHERE id=$1 AND is_active AND role='user'
       AND $2=ANY(array_append(branch_ids,branch_id)) FOR SHARE`,[employeeId,customer.branch_id]);
    if (!rowCount) fail(400,'Choose an active RSO from the same showroom.');
    const reason = `Missed occasion on ${occasionDate}`;
    const { rows: [task] } = await db.query(`INSERT INTO crm.customer_tasks(customer_id,workflow,source_event_key,source_type,source_ref,
        reason,assigned_employee_id,task_state,due_at) VALUES ($1::bigint,'callback',${missedOccasionKeySql('$1::bigint','$2')},'occasion',to_char($2::date,'YYYY-MM-DD'),
        $3,$4,'assigned',NOW()) ON CONFLICT(workflow,source_event_key) DO NOTHING RETURNING id,version`,[customerId,occasionDate,reason,employeeId]);
    if (!task) fail(409,'This call already has an assigned callback. Refresh the list.');
    const result = {task_id:task.id, assigned_employee_id:Number(employeeId), version:task.version};
    await db.query(`INSERT INTO crm.customer_activity_events(customer_id,task_id,event_type,actor_type,actor_id,actor_name,
        reason,before_state,after_state,request_key,request_fingerprint,result)
        VALUES($1,$2,'task_created','employee',$3,$4,$5,$6,$7,$8,$9,$10)`,
        [customerId,task.id,actorId,user.full_name || user.name || null,reason,
         {assigned_employee_id:missed.employee_id,occasion_date:occasionDate},
         {assigned_employee_id:Number(employeeId),task_state:'assigned',occasion_date:occasionDate},requestKey,fp,result]);
    return {...result,replayed:false};
}

