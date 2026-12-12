import { createHash } from 'node:crypto';
import { pool } from '../config/db.js';
import { occasionOwnerJoin } from './celebrationEvents.service.js';
import { recordAssignedWishTx, scopeFor, withOccasionWrite } from './celebrations.service.js';
import { contactRestrictedSql, maskContact } from './contactPrivacy.service.js';
import { istDay } from './customerWorkflow.service.js';
import { isIsoDate } from './customerPurchaseHistory.service.js';
import { linkableMobile } from './mobileIdentity.service.js';
import { missedOccasionKeySql } from './missedOccasions.service.js';

export const WISH_FILE_LIMIT = 10 * 1024 * 1024;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const notFound = () => fail(404, 'This occasion is unavailable for this employee.');

export function requireWishEmployee(user, now = Date.now()) {
    if (user?.account_type !== 'employee' || user.role !== 'user') fail(403, 'Only the assigned RSO can use this action.');
    const issued = user.iat;
    if (!Number.isSafeInteger(issued) || issued <= 0 || issued > Math.floor(now / 1000) || istDay(issued * 1000) !== istDay(now)) {
        fail(401, 'Sign in today to work your call list.');
    }
}

export function wishLink(value) {
    if (value == null || value === '') return null;
    if (typeof value !== 'string') fail(400, 'Enter a valid HTTPS link.');
    const text = value.trim();
    if (!text) return null;
    if (text.length > 2048 || !/^https:\/\//i.test(text) || /[\s\\\u0000-\u001f\u007f]/.test(text)) {
        fail(400, 'Enter a valid HTTPS link of up to 2,048 characters.');
    }
    let url;
    try { url = new URL(text); } catch { fail(400, 'Enter a valid HTTPS link.'); }
    if (url.username || url.password || !url.hostname) fail(400, 'Use a link without embedded login details.');
    // The ERP stores the original private URL without fetching it or changing its provider permissions.
    return text;
}

const matches = (bytes, text, start = 0) => bytes.toString('latin1', start, start + text.length) === text;
const isoMedia = bytes => bytes.length >= 12 && matches(bytes, 'ftyp', 4);
const signatures = {
    jpg: ['image/jpeg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
    png: ['image/png', b => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'],
    webp: ['image/webp', b => matches(b, 'RIFF') && matches(b, 'WEBP', 8)],
    pdf: ['application/pdf', b => matches(b, '%PDF-')],
    mp3: ['audio/mpeg', b => matches(b, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 6) !== 0)],
    wav: ['audio/wav', b => matches(b, 'RIFF') && matches(b, 'WAVE', 8)],
    m4a: ['audio/mp4', isoMedia],
    mp4: ['video/mp4', isoMedia],
    aac: ['audio/aac', b => (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) || matches(b, 'ADIF')],
    ogg: ['audio/ogg', b => matches(b, 'OggS')],
    webm: ['video/webm', b => b.subarray(0, 4).toString('hex') === '1a45dfa3'],
};

export function wishAttachment(file) {
    if (!file) return null;
    const data = file.buffer;
    if (!Buffer.isBuffer(data) || !data.length) fail(400, 'Choose a non-empty file.');
    if (data.length > WISH_FILE_LIMIT) fail(413, 'Choose an attachment up to 10 MB.');
    const name = String(file.originalname || '').split(/[\\/]/).pop().trim();
    if (!name || name.length > 180 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name)) fail(400, 'Choose a file with a valid name.');
    const extension = /\.([A-Za-z0-9]+)$/.exec(name)?.[1].toLowerCase();
    const key = extension === 'jpeg' ? 'jpg' : extension;
    const format = Object.hasOwn(signatures, key) && signatures[key];
    if (!format || !format[1](data)) fail(415, 'Choose a supported image, PDF, audio or video file matching its extension.');
    const type = key === 'webm' && file.mimetype === 'audio/webm' ? 'audio/webm' : format[0];
    return { name, type, data };
}

function coordinates(input, now) {
    const day = input.celebrationDate;
    const branchId = Number(input.branchId);
    if (!Number.isInteger(branchId) || branchId < 1 || branchId > 2147483647 ||
        typeof input.custId !== 'string' || !input.custId.trim() || input.custId.length > 200 ||
        typeof day !== 'string' || !isIsoDate(day)) {
        fail(400, 'Choose a customer and occasion from your call list.');
    }
    if (day > istDay(now)) fail(409, 'Open today’s call list for this occasion.');
    return { branchId, custId: input.custId, day };
}

export function wishMobile(value) {
    const raw = String(value || '').trim();
    if (!/^\+?[\d\s().-]+$/.test(raw)) return null;
    const digits = raw.replace(/\D/g, '');
    if (raw.startsWith('+') && !digits.startsWith('91')) return /^[1-9]\d{7,14}$/.test(digits) ? '+' + digits : null;
    if (!/^(?:91|0)?[6-9]\d{9}$/.test(digits)) return null;
    const local = linkableMobile(digits);
    return local ? '+91' + local : null;
}

// A dated handoff grants access to this occurrence only. Recheck current employee
// membership and task ownership even when reopening the receipt after completion.
const delegatedJoins = (day, actor) => `JOIN crm.customer_tasks delegated ON delegated.customer_id=c.id
    AND delegated.workflow='callback' AND delegated.source_type='occasion'
    AND delegated.source_event_key=${missedOccasionKeySql('c.id',day)}
    JOIN hr.employees receiver ON receiver.id=delegated.assigned_employee_id
    AND receiver.id=${actor} AND receiver.is_active AND receiver.role='user'
    AND c.branch_id=ANY(array_append(receiver.branch_ids,receiver.branch_id))`;

async function lookup(db, user, { branchId, custId, day }, { lockCustomer = false } = {}) {
    if (day < istDay()) {
        const {rows:[delegated]} = await db.query(`SELECT c.mobile,ce.id,COALESCE(ce.call_status,'pending') AS call_status,
            COALESCE(ce.celebrated,false) AS celebrated,delegated.id AS handoff_id,
            CASE WHEN ce.wish_evidence_employee_id=receiver.id THEN ce.wish_private_link END AS private_link,
            CASE WHEN ce.wish_evidence_employee_id=receiver.id THEN ce.wish_file_name END AS file_name,
            CASE WHEN ce.wish_evidence_employee_id=receiver.id THEN ce.wish_file_type END AS content_type
            FROM crm.customers c JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active
            ${delegatedJoins('$3','$4')}
            LEFT JOIN crm.celebrations ce ON ce.branch_id=c.branch_id AND ce.cust_id=c.cust_id AND ce.celebration_date=$3::date
            WHERE c.branch_id=$1 AND c.cust_id=$2 AND NOT ${contactRestrictedSql('c')}
              AND ((delegated.task_state IN ('assigned','snoozed','in_progress','open') AND
                (delegated.due_at AT TIME ZONE 'Asia/Kolkata')::date <= (now() AT TIME ZONE 'Asia/Kolkata')::date
                AND COALESCE(ce.call_status,'pending') IN ('pending','no_answer')) OR
                (delegated.task_state='completed' AND ce.call_status='wished' AND ce.wish_evidence_employee_id=receiver.id))
            ${lockCustomer ? 'FOR UPDATE OF delegated,c' : ''}`,[branchId,custId,day,Number(user.sub ?? user.id)]);
        if (delegated) return delegated;
    }
    const scope = scopeFor(user, 4, { ownerJoined: true });
    const { rows: [row] } = await db.query(`SELECT c.mobile, ce.id, COALESCE(ce.call_status,'pending') AS call_status,
        COALESCE(ce.celebrated,false) AS celebrated,
        CASE WHEN ce.wish_evidence_employee_id=occasion_owner.id THEN ce.wish_private_link END AS private_link,
        CASE WHEN ce.wish_evidence_employee_id=occasion_owner.id THEN ce.wish_file_name END AS file_name,
        CASE WHEN ce.wish_evidence_employee_id=occasion_owner.id THEN ce.wish_file_type END AS content_type
        FROM crm.customers c JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active
        ${occasionOwnerJoin()}
        LEFT JOIN crm.celebrations ce ON ce.branch_id=c.branch_id AND ce.cust_id=c.cust_id AND ce.celebration_date=$3::date
        WHERE c.branch_id=$1 AND c.cust_id=$2 AND NOT ${contactRestrictedSql('c')} ${scope.sql}
          AND (crm.occurrence_on(COALESCE(c.corrected_birthday,c.birthday), EXTRACT(YEAR FROM $3::date)::int)=$3::date
               OR crm.occurrence_on(COALESCE(c.corrected_anniversary,c.anniversary), EXTRACT(YEAR FROM $3::date)::int)=$3::date
               OR jsonb_array_length(ce.manager_events)>0 OR (ce.call_status='wished' AND ce.wish_evidence_employee_id=occasion_owner.id))
          AND COALESCE(ce.call_status,'pending') IN ('pending','no_answer','wished')
        ${lockCustomer ? 'FOR UPDATE OF c' : ''}`, [branchId, custId, day, ...scope.params]);
    if (!row) notFound();
    return row;
}

function present(row, user) {
    return { id: row.id || null, call_status: row.call_status,
        mobile: row.call_status === 'wished' ? null : maskContact(wishMobile(row.mobile), user, { purpose: 'assigned_call' }),
        evidence: { privateLink: row.private_link || null, fileName: row.file_name || null, contentType: row.content_type || null } };
}

export async function getOccasionWish(user, input) {
    const now = Date.now();
    requireWishEmployee(user, now);
    const coords = coordinates(input, now);
    const row = await lookup(pool, user, coords);
    if (coords.day < istDay(now) && row.call_status !== 'wished' && !row.handoff_id) notFound();
    return present(row, user);
}

export async function saveOccasionWish(user, input, upload) {
    const now = Date.now();
    requireWishEmployee(user, now);
    const coords = coordinates(input, now);
    const { requestKey } = input;
    if (typeof requestKey !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(requestKey)) fail(400, 'A valid request identifier is required.');
    const link = wishLink(input.privateLink);
    const file = wishAttachment(upload);
    const owner = Number(user.sub ?? user.id);
    const fingerprint = createHash('sha256').update(JSON.stringify(['assigned-wish:v1', owner, coords.branchId, coords.custId, coords.day,
        link, file?.name, file?.type, file && createHash('sha256').update(file.data).digest('hex')])).digest('hex');
    return withOccasionWrite(requestKey, async client => {
        await lookup(client, user, coords, { lockCustomer: true });
        // Photo uploads can update the celebration directly. Serialize on the customer/day
        // row as well, preserving an existing "celebrated" score and its photo.
        const key = [coords.branchId, coords.custId, coords.day];
        await client.query(`INSERT INTO crm.celebrations(branch_id,cust_id,celebration_date) VALUES ($1,$2,$3)
            ON CONFLICT (branch_id,cust_id,celebration_date) DO NOTHING`, key);
        await client.query(`SELECT id FROM crm.celebrations WHERE branch_id=$1 AND cust_id=$2 AND celebration_date=$3 FOR UPDATE`, key);
        const current = await lookup(client, user, coords);
        const { rows: [seen] } = await client.query('SELECT request_fingerprint FROM crm.customer_activity_events WHERE request_key=$1', [requestKey]);
        if (seen) {
            if (seen.request_fingerprint !== fingerprint) fail(409, 'This request was already used for a different wish.');
            return present(current, user);
        }
        if (current.call_status === 'wished') fail(409, 'This occasion is already marked Wished. Refresh your call list.');
        requireWishEmployee(user);
        if (coords.day !== istDay() && !current.handoff_id) fail(409, 'Open today’s call list for this occasion.');
        const result = await recordAssignedWishTx(client, { ...coords, user, celebrated: current.celebrated, requestKey, fingerprint });
        if (!result.history.call_id) fail(409, 'This occasion was already updated. Refresh your call list.');
        await client.query(`UPDATE crm.celebrations SET wish_evidence_employee_id=$2, wish_private_link=$3,
                wish_file_name=$4, wish_file_type=$5, wish_file_data=$6 WHERE id=$1`,
            [result.id, owner, link, file?.name || null, file?.type || null, file?.data || null]);
        if (current.handoff_id) {
            await client.query(`UPDATE crm.customer_tasks SET task_state='completed',version=version+1,completed_at=now(),
                updated_at=now(),claimed_by_id=NULL,claimed_by_type=NULL,claimed_by_name=NULL,claimed_at=NULL WHERE id=$1`,[current.handoff_id]);
            await client.query(`INSERT INTO crm.customer_activity_events(customer_id,task_id,call_id,event_type,actor_type,actor_id,
                actor_name,reason,before_state,after_state,request_key,request_fingerprint,result)
                SELECT customer_id,id,$2,'task_completed','employee',$3,$4,'Occasion marked Wished',
                       jsonb_build_object('assigned_employee_id',assigned_employee_id),
                       jsonb_build_object('task_state',task_state,'assigned_employee_id',assigned_employee_id,'version',version),
                       $5,$6,jsonb_build_object('task_id',id,'call_id',$2::bigint) FROM crm.customer_tasks WHERE id=$1`,
                [current.handoff_id,result.history.call_id,owner,user.full_name || user.name || null,requestKey+':complete',fingerprint]);
        }
        return present(await lookup(client, user, coords), user);
    });
}

export async function getWishAttachment(user, id) {
    requireWishEmployee(user);
    if (!/^[1-9]\d{0,17}$/.test(String(id))) notFound();
    const scope = scopeFor(user, 2, { ownerJoined: true });
    const { rows: [file] } = await pool.query(`SELECT ce.wish_file_name AS name, ce.wish_file_type AS type, ce.wish_file_data AS data
        FROM crm.celebrations ce JOIN crm.customers c ON c.branch_id=ce.branch_id AND c.cust_id=ce.cust_id
        JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active ${occasionOwnerJoin()}
        WHERE ce.id=$1 AND ce.call_status='wished' AND ce.wish_file_data IS NOT NULL AND ce.wish_evidence_employee_id=occasion_owner.id
            AND NOT ${contactRestrictedSql('c')} ${scope.sql}`, [id, ...scope.params]);
    if (file) return file;
    const {rows:[delegatedFile]} = await pool.query(`SELECT ce.wish_file_name AS name,ce.wish_file_type AS type,ce.wish_file_data AS data
        FROM crm.celebrations ce JOIN crm.customers c ON c.branch_id=ce.branch_id AND c.cust_id=ce.cust_id
        JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active
        ${delegatedJoins('ce.celebration_date','$2')}
        WHERE ce.id=$1 AND ce.call_status='wished' AND ce.wish_file_data IS NOT NULL AND delegated.task_state='completed'
          AND ce.wish_evidence_employee_id=receiver.id AND NOT ${contactRestrictedSql('c')}`,[id,Number(user.sub ?? user.id)]);
    if (!delegatedFile) notFound();
    return delegatedFile;
}
