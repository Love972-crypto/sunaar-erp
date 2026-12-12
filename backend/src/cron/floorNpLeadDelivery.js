import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { NOT_PURCHASED_LABELS } from '../services/floorWheel.js';
import { linkableMobile } from '../services/mobileIdentity.service.js';

// The URL contains a credential. Never log it, remote bodies, or customer data.
export function floorNpWebhookConfig(env) {
    if (!env.ERP_CRM_NP_WEBHOOK_URL?.trim()) return null;
    const secret = env.ERP_CRM_NP_WEBHOOK_SECRET?.trim();
    let url;
    try { url = new URL(env.ERP_CRM_NP_WEBHOOK_URL); } catch { /* reject below */ }
    const trustedOrigin = env.ERP_CRM_NP_WEBHOOK_ORIGIN || 'https://crmapi.anvatrix.org';
    if (!secret || !url || url.protocol !== 'https:' || url.origin !== trustedOrigin || url.username || url.password
        || url.search || url.hash || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)
        || isIP(url.hostname) || /\.(?:local|localhost|internal)$/i.test(url.hostname)
        || !/^\/v1\/public\/lead-webhooks\/wh_[A-Za-z0-9_-]{24}$/.test(url.pathname)) {
        throw new Error('invalid_webhook_config');
    }
    return { url: url.href, secret };
}

// Claim in a single statement. No database lock is held while awaiting CRM;
// another process can reclaim an interrupted request when this lease expires.
const CLAIM = `WITH due AS (
    SELECT visit_id FROM crm.floor_np_lead_outbox
     WHERE delivered_at IS NULL AND next_attempt_at <= now()
     ORDER BY next_attempt_at, visit_id LIMIT 1 FOR UPDATE SKIP LOCKED
), claimed AS (
    UPDATE crm.floor_np_lead_outbox o SET attempts = o.attempts + 1,
           next_attempt_at = now() + interval '1 minute'
      FROM due WHERE o.visit_id = due.visit_id
    RETURNING o.visit_id, o.attempts
)
SELECT c.visit_id, c.attempts, v.status, v.purchased, v.customer_name, v.customer_mobile,
       to_char(v.visit_date, 'YYYY-MM-DD') AS visit_date, v.token_no,
       b.code AS branch_code, b.name AS branch_name,
       coalesce(nullif(trim(e.full_name), ''), v.closed_by_name) AS rso_name,
       e.emp_code AS rso_code, v.not_purchased_reason, v.not_purchased_note
  FROM claimed c JOIN crm.floor_visits v ON v.id = c.visit_id
  LEFT JOIN core.branches b ON b.id = v.branch_id
  LEFT JOIN hr.employees e ON e.id = v.assigned_employee_id`;

// A late result may not overwrite a newer claim. A NULL delay is a final
// disposition; suppressed/ineligible rows remain identifiable as unconverted.
const FINISH = `UPDATE crm.floor_np_lead_outbox
   SET delivered_at = CASE WHEN $3::boolean THEN now() ELSE NULL END,
       last_error = $4,
       next_attempt_at = CASE WHEN $5::integer IS NULL THEN 'infinity'::timestamptz
                              ELSE now() + $5 * interval '1 second' END
 WHERE visit_id = $1 AND attempts = $2 AND delivered_at IS NULL`;

function visitPayload(row, phone) {
    const showroom = [row.branch_code, row.branch_name].filter(Boolean).join(' · ');
    const rso = [row.rso_name, row.rso_code].filter(Boolean).join(' · ');
    const message = [
        `ERP no-purchase visit #${row.visit_id} · ${row.visit_date} · Token ${row.token_no}`,
        showroom && `Showroom: ${showroom}`,
        rso && `RSO: ${rso}`,
        row.not_purchased_reason && `Reason: ${NOT_PURCHASED_LABELS[row.not_purchased_reason] || row.not_purchased_reason}`,
        row.not_purchased_note && `Note: ${row.not_purchased_note}`,
    ].filter(Boolean).join('\n').slice(0, 2000);
    return {
        event_id: `sunaar-erp:floor-non-purchase:${row.visit_id}`,
        phone: `+91${phone}`, ...(row.customer_name?.trim() && { name: row.customer_name.trim() }),
        message, event_note: message, utm_source: 'sunaar_erp', utm_medium: 'showroom_floor',
    };
}

const maxDelay = 6 * 60 * 60;
function retryDelay(attempt, retryAfter) {
    const backoff = Math.min(maxDelay, 30 * 2 ** Math.min(attempt - 1, 10));
    if (!retryAfter) return backoff;
    const seconds = /^\d+$/.test(retryAfter)
        ? Number(retryAfter) : Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000);
    return Number.isFinite(seconds) ? Math.min(maxDelay, Math.max(backoff, seconds)) : backoff;
}

async function sendVisit(row, config, request) {
    if (row.status !== 'closed' || row.purchased !== false) return { error: 'visit_ineligible' };
    const phone = linkableMobile(row.customer_mobile);
    if (!phone) return { error: 'missing_valid_phone', delay: maxDelay };
    const body = JSON.stringify(visitPayload(row, phone));
    const headers = {
        'Content-Type': 'application/json',
        'X-Anvatrix-Signature': 'sha256=' + createHmac('sha256', config.secret).update(body).digest('hex'),
    };
    const delay = retryDelay(row.attempts);
    let response;
    try {
        response = await request(config.url, {
            method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) {
            const status = response.status;
            return { error: `crm_http_${status}`, delay: retryDelay(row.attempts, response.headers.get('retry-after')) };
        }
        const ack = await response.json();
        if (ack?.ok === true) {
            if (['created', 'merged', 'deduped'].includes(ack.status)) return { delivered: true };
            if (ack.status === 'suppressed') return { error: 'crm_suppressed' };
        }
        return { error: 'crm_invalid_ack', delay };
    } catch {
        return { error: 'crm_request_failed', delay };
    } finally {
        if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
    }
}

export async function deliverNextFloorNpLead(db, config, request = fetch) {
    const { rows: [visit] } = await db.query(CLAIM);
    if (!visit) return false;
    const result = await sendVisit(visit, config, request);
    await db.query(FINISH, [visit.visit_id, visit.attempts, result.delivered === true, result.error ?? null, result.delay ?? null]);
    return true;
}

export function startFloorNpLeadWorker(db, env = process.env) {
    let config;
    try { config = floorNpWebhookConfig(env); } catch {
        console.error('[floor-np-leads] invalid_webhook_config');
    }
    if (!config) return;
    let stopped = false, timer;
    const poll = async () => {
        let worked = false;
        try { worked = await deliverNextFloorNpLead(db, config); }
        catch { console.error('[floor-np-leads] outbox_unavailable'); }
        if (!stopped) {
            timer = setTimeout(poll, worked ? 2_000 : 5_000);
            timer.unref();
        }
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
}
