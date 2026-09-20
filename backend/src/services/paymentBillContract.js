// Payment v1 monetary expressions are deliberately distinct from signed-line Sales totals.
const MODES = ['app', 'cash', 'cc', 'cheque', 'cn', 'credit', 'neft', 'upi', 'adv', 'bok', 'coa', 'gep', 'grn', 'ibt', 'sep', 'sls'];
export const paymentBillCtes = (range, ids) => {
    // ROSTER (W2-10): report-scope floor. core.v_active_branches exposes the
    // active flag without filtering on it, so it is stated explicitly.
    const floor = (alias, date) => `${alias}._branch_id = ANY($3::int[])
        AND EXISTS (SELECT 1 FROM core.v_active_branches rb WHERE rb.id=${alias}._branch_id
            AND rb.is_active=TRUE AND rb.active_since IS NOT NULL AND ${alias}.${date}>=rb.active_since)`;
    const gross = 'GREATEST(s.qty, 0) * GREATEST(s.finalsalepricewithtax, 0)';
    const returned = 'CASE WHEN s.qty < 0 THEN ABS(s.finalsalepricewithtax) ELSE 0 END';
    const knownSaleSum = (expr) => `CASE WHEN COUNT(*) FILTER (WHERE s.qty IS NULL OR s.finalsalepricewithtax IS NULL)>0 THEN NULL ELSE SUM(${expr}) END`;
    const maxMode = `GREATEST(${MODES.map(mode => `p.m_${mode}`).join(',')})`;
    return { params: [range.from, range.to, ids], cte: `
        WITH sales_per_bill AS (
            SELECT s.unique_bill_id, MAX(s.fy_year)::int AS fy_year, MAX(s._branch_id) AS branch_id,
                   MAX(s.branch_code) AS branch_code, MAX(s.branch_name) AS branch_name,
                   MAX(s.invno) AS invoice_no, MIN(s.sale_date)::text AS sale_date,
                   (${knownSaleSum(gross)})::float AS sale_gross,
                   (${knownSaleSum(returned)})::float AS sale_return,
                   BOOL_OR(s.qty < 0) AS sale_has_return, MAX(s.rsoname) AS sales_rso_name,
                   COUNT(*)::int AS source_rows
              FROM sales.v_transactions s
             WHERE s.sale_date BETWEEN $1::date AND $2::date
               AND s.invno IS NOT NULL AND TRIM(s.invno) <> '' AND ${floor('s', 'sale_date')}
             GROUP BY s.unique_bill_id
        ), pay_per_bill AS (
            SELECT p.unique_bill_id, MAX(p.fy_year)::int AS fy_year, MAX(p._branch_id) AS branch_id,
                   MAX(p.branch_code) AS branch_code, MAX(p.branch_name) AS branch_name,
                   MAX(p.invoice_no) AS invoice_no, MAX(p.invoice_date)::text AS pay_date,
                   (CASE WHEN COUNT(*) FILTER (WHERE p.invoice_amt IS NULL)>0 THEN NULL ELSE SUM(p.invoice_amt) END)::float AS pay_net,
                   (CASE WHEN COUNT(*) FILTER (WHERE p.invoice_amt IS NULL)>0 THEN NULL ELSE SUM(GREATEST(p.invoice_amt,0)) END)::float AS pay_gross,
                   (CASE WHEN COUNT(*) FILTER (WHERE p.invoice_amt IS NULL)>0 THEN NULL ELSE -SUM(LEAST(p.invoice_amt,0)) END)::float AS pay_return,
                   MAX(p.customer_id) AS customer_id, MAX(p.cut_name) AS customer_name,
                   MAX(p.rso_name) AS pay_rso_name, COUNT(*)::int AS source_rows,
                   ${MODES.map(mode => `SUM(COALESCE(p.${mode},0))::float AS m_${mode}`).join(',')}
              FROM payments.v_collections p
             WHERE p.invoice_date BETWEEN $1::date AND $2::date
               AND p.invoice_no IS NOT NULL AND TRIM(p.invoice_no) <> '' AND ${floor('p', 'invoice_date')}
             GROUP BY p.unique_bill_id
        ), per_bill AS (
            SELECT COALESCE(s.unique_bill_id,p.unique_bill_id) AS unique_bill_id,
                   COALESCE(s.fy_year,p.fy_year) AS fy_year,
                   COALESCE(s.branch_id,p.branch_id) AS branch_id,
                   COALESCE(s.branch_code,p.branch_code) AS branch_code,
                   COALESCE(s.branch_name,p.branch_name) AS branch_name,
                   COALESCE(s.invoice_no,p.invoice_no) AS invoice_no,
                   COALESCE(s.sale_date,p.pay_date) AS sale_date,
                   s.sale_gross, s.sale_return, (s.sale_gross-s.sale_return)::float AS sale_net_value,
                   s.sale_has_return, p.pay_net AS pay_net_value, p.pay_gross, p.pay_return,
                   p.customer_id, p.customer_name, COALESCE(p.pay_rso_name,s.sales_rso_name) AS rso_name,
                   s.unique_bill_id IS NOT NULL AS sales_present,
                   p.unique_bill_id IS NOT NULL AS payments_present,
                   s.unique_bill_id IS NULL AS only_in_pay,
                   p.unique_bill_id IS NULL AS only_in_sales,
                   (s.sale_gross-s.sale_return-p.pay_net)::float AS net_value_diff,
                   CASE WHEN ${maxMode}>0 THEN ${maxMode} ELSE NULL END AS top_mode_value,
                   CASE WHEN ${maxMode}>0 THEN CASE ${maxMode}
                       ${MODES.map(mode => `WHEN p.m_${mode} THEN '${mode.toUpperCase()}'`).join(' ')}
                       END ELSE NULL END AS top_mode_label,
                   CASE WHEN s.unique_bill_id IS NULL THEN 'ONLY_PAY'
                        WHEN p.unique_bill_id IS NULL AND s.sale_gross>0 THEN 'MISSING'
                        WHEN p.unique_bill_id IS NULL THEN 'ONLY_SALES'
                        WHEN s.sale_gross IS NULL OR s.sale_return IS NULL OR p.pay_net IS NULL THEN 'UNAVAILABLE'
                        WHEN ABS(s.sale_gross-s.sale_return-p.pay_net)<1 THEN 'MATCH'
                        WHEN s.sale_has_return THEN 'DIFF_GRN' ELSE 'DIFF_OTHER' END AS match_status
              FROM sales_per_bill s FULL OUTER JOIN pay_per_bill p ON p.unique_bill_id=s.unique_bill_id
        )` };
};
