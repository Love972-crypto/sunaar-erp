import { customerScope } from './crmCustomer.service.js';
import { withLinkOverrides } from './crmLinkOverrides.service.js';
import { configuredHistoryStartSql, LINKED_BILL_STATES_SQL, purchaseHistoryCtesForRoster } from './customerPurchaseHistory.service.js';

/* Only rows in the original operational queue may leave this statement. The
   benchmark includes all comparable customer records of the same showroom,
   even when the employee owns only one of them. No peer records are returned. */
const rankedQueueSql = (queue, scope, linkOverrides) => {
    const day = '$1::date';
    // Include today and exclude the same calendar day twelve months ago.
    const from = `((${day} - INTERVAL '12 months')::date + 1)`;
    const configuredStart = configuredHistoryStartSql();
    const historyFrom = `GREATEST(${from},s.active_since,CASE WHEN c.created_date IS NOT NULL THEN LEAST(c.created_date,p.first_purchase) END)`;
    return `WITH queue AS (${queue.sql}),
        visible AS (SELECT * FROM queue WHERE NOT queue.contact_restricted),
        eligible_seeds AS (
            SELECT DISTINCT c.unique_customer_id, c.branch_id
            FROM visible v JOIN crm.v_customers c ON c.unique_customer_id=v.unique_customer_id AND c.branch_id=v.branch_id
            WHERE ${scope.sql}
        ), showrooms AS (
            SELECT b.id,b.code,b.active_since FROM core.v_active_branches b
            WHERE b.id IN (SELECT branch_id FROM eligible_seeds)
        ), roster AS (
            -- Read every line of an eligible invoice, including lines before
            -- the reporting window. ERP bill keys cannot cross the April FY.
            SELECT id, GREATEST(active_since, (date_trunc('year', ${from} - INTERVAL '3 months') + INTERVAL '3 months')::date) AS active_since
            FROM showrooms WHERE active_since IS NOT NULL
        ), ${purchaseHistoryCtesForRoster({ asOfParam: '$1', linkOverrides })},
        purchase AS (
            SELECT q.branch_id,q.unique_customer_id,SUM(q.net_amount) AS spend,
                COUNT(*)::int AS bills,MIN(q.purchase_date) AS first_purchase,MAX(q.purchase_date) AS last_purchase
            FROM qualified_bills q
            WHERE q.link_state IN ${LINKED_BILL_STATES_SQL} AND q.purchase_date >= ${from}
            GROUP BY q.branch_id,q.unique_customer_id
        ), uncertain_keys AS (
            SELECT b.unique_customer_id FROM observed_bills b
            WHERE b.link_state IN ${LINKED_BILL_STATES_SQL} AND b.invalid_lines>0
              AND COALESCE(b.purchase_date,b.last_movement)>=${from}
            UNION
            -- A bill with conflicting payment identities counts for nobody.
            -- Each named participant needs review until the link is resolved.
            SELECT p.unique_customer_id FROM qualified_bills b JOIN payments.v_collections p
              ON p._branch_id=b.branch_id AND p.invoice_no=b.invoice_no AND p.unique_bill_id=b.unique_bill_id
            WHERE b.link_state='ambiguous' AND b.purchase_date>=${from} AND p.invoice_date<=${day}
        ), gaps AS (
            SELECT h.branch_code, MAX(h.sale_date) AS last_gap
            FROM sales.branch_heal_queue h JOIN showrooms s ON s.code=h.branch_code
            WHERE h.status IN ('pending','stuck') AND h.sale_date BETWEEN ${from} AND ${day}
            GROUP BY h.branch_code
        ), history AS (
            SELECT c.branch_id, c.unique_customer_id, p.spend, p.bills, p.last_purchase,
                (s.active_since IS NULL OR ${configuredStart} IS NULL OR u.unique_customer_id IS NOT NULL
                 OR ${configuredStart} > ${historyFrom} OR g.last_gap >= ${historyFrom}) IS TRUE AS incomplete
            FROM crm.customers c JOIN showrooms s ON s.id=c.branch_id
            LEFT JOIN purchase p ON p.branch_id=c.branch_id AND p.unique_customer_id=c.unique_customer_id
            LEFT JOIN uncertain_keys u ON u.unique_customer_id=c.unique_customer_id
            LEFT JOIN gaps g ON g.branch_code=s.code
        ), scores AS (
            -- COUNT with the default RANGE frame is the number at or below
            -- this value, including ties. The shared denominator is the number
            -- of ranked showroom customers; integer numerators preserve ties.
            SELECT h.*, COUNT(*) OVER (PARTITION BY branch_id) AS peers,
                60 * COUNT(*) OVER (PARTITION BY branch_id ORDER BY spend)
              + 25 * COUNT(*) OVER (PARTITION BY branch_id ORDER BY bills)
              + 15 * COUNT(*) OVER (PARTITION BY branch_id ORDER BY last_purchase) AS weighted_rank
            FROM history h WHERE NOT incomplete AND bills > 0
        ), positions AS (
            SELECT s.*, RANK() OVER (PARTITION BY branch_id ORDER BY weighted_rank DESC) AS position
            FROM scores s
        ), ranked AS (
            SELECT v.*, CASE WHEN p.position IS NULL THEN 'unranked'
                             WHEN (p.position - 1) * 10 < p.peers THEN 'high' ELSE 'standard' END AS priority_level,
                COALESCE(h.incomplete,TRUE) AS priority_review,
                ROUND(p.weighted_rank::numeric/p.peers,2)::float8 AS priority_score,
                p.weighted_rank::numeric/p.peers AS exact_score,
                p.spend AS total_spend,
                CASE WHEN NOT h.incomplete THEN COALESCE(p.bills,0) END AS purchase_count,
                CASE WHEN NOT h.incomplete THEN GREATEST(COALESCE(p.bills,0)-1,0) END AS repeat_purchases,
                to_char(p.last_purchase,'YYYY-MM-DD') AS last_purchase
            FROM visible v LEFT JOIN eligible_seeds e ON e.unique_customer_id=v.unique_customer_id AND e.branch_id=v.branch_id
            LEFT JOIN history h ON h.unique_customer_id=e.unique_customer_id AND h.branch_id=e.branch_id
            LEFT JOIN positions p ON p.unique_customer_id=e.unique_customer_id AND p.branch_id=e.branch_id
        )`;
};

const readRanked = async (db, { queue, user }, paging, select) => {
    const scope = customerScope(user, { start: queue.values.length + 1 });
    const values = [...queue.values, ...scope.params];
    const refs = paging.map((_, index) => '$' + (values.length + index + 1));
    const { value } = await withLinkOverrides((linkOverrides) =>
        db.query(rankedQueueSql(queue, scope, linkOverrides) + select(...refs), [...values, ...paging]));
    return value.rows;
};

export const rankedCallPage = async (db, { queue, user, limit, offset, dueOrder }) => {
    try {
        const rows = await readRanked(db, { queue, user }, [limit, offset], (size, skip) => `
            SELECT * FROM ranked ORDER BY CASE priority_level WHEN 'high' THEN 1 WHEN 'standard' THEN 2 ELSE 3 END,
                exact_score DESC NULLS LAST, ${dueOrder} LIMIT ${size} OFFSET ${skip}`);
        return rows.map(({ exact_score, ...row }) => row);
    } catch (error) {
        // Legacy installations may have operational calls before their sales
        // readers. Keep those calls usable and report genuinely unknown data.
        if (error?.code !== '42P01' || !/relation "(sales\.(v_transactions|branch_heal_queue)|payments\.v_collections|core\.v_active_branches|crm\.v_customers)" does not exist/.test(error.message)) throw error;
        const n = queue.values.length;
        const { rows } = await db.query(`WITH queue AS (${queue.sql})
            SELECT * FROM queue WHERE NOT queue.contact_restricted ORDER BY ${dueOrder}
            LIMIT $${n+1} OFFSET $${n+2}`, [...queue.values, limit, offset]);
        return rows.map((row) => ({
            ...row, priority_level: 'unranked', priority_review: true, priority_score: null,
            total_spend: null, purchase_count: null, repeat_purchases: null, last_purchase: null,
        }));
    }
};

/* Filter the full showroom ranking before counting or taking a page. An empty
   or out-of-range page still reports the correct total in this one snapshot. */
export const rankedReminderPage = async (db, { queue, user, page, perPage }) => {
    const records = await readRanked(db, { queue, user }, [perPage, page], (size, requested) => `,
        reminders AS (SELECT * FROM ranked WHERE priority_level='high'),
        counts AS (SELECT COUNT(*)::int AS total FROM reminders),
        bounds AS (SELECT total, LEAST(${requested}::numeric,
            GREATEST(1,CEIL(total::numeric/${size}::int)))::int AS page FROM counts)
        SELECT b.total, b.page, r.* FROM bounds b LEFT JOIN LATERAL (
            SELECT source_id, unique_customer_id, customer_code, customer_name, branch_id, branch_code,
                owner_name, detail, due_date, priority_level, priority_score, exact_score
            FROM reminders ORDER BY exact_score DESC,branch_id,source_id
            LIMIT ${size} OFFSET ((b.page-1)::bigint * ${size})
        ) r ON TRUE ORDER BY r.exact_score DESC,r.branch_id,r.source_id`);
    const { total, page: actualPage } = records[0];
    const rows = records.filter((row) => row.source_id !== null)
        .map(({ total: _total, page: _page, exact_score: _sort, ...row }) => row);
    return { total, page: actualPage, perPage, pages: Math.ceil(total / perPage), rows };
};
