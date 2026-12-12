-- One attendance day per employee who successfully signed in to the ERP.
-- Pass inclusive IST dates to psql with -v from_date=YYYY-MM-DD -v to_date=YYYY-MM-DD.
-- A missing row means no confirmed sign-in evidence. Login auditing is best effort.
WITH bounds AS (
    SELECT :'from_date'::date::timestamp AT TIME ZONE 'Asia/Kolkata' AS starts_at,
           (:'to_date'::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata' AS ends_at,
           (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date AS today_ist
), audited AS (
    SELECT (a.created_at AT TIME ZONE 'Asia/Kolkata')::date AS attendance_date,
           a.account_id AS employee_id,
           MIN(a.created_at) AS observed_login_at
      FROM audit.login_audit a
      CROSS JOIN bounds b
     WHERE a.account_type = 'employee' AND a.account_id IS NOT NULL AND a.success
       AND a.identifier <> 'password_reset' AND NOT starts_with(a.identifier, 'password_reset:')
       AND a.created_at >= b.starts_at AND a.created_at < b.ends_at
       AND a.created_at <= CURRENT_TIMESTAMP
     GROUP BY (a.created_at AT TIME ZONE 'Asia/Kolkata')::date, a.account_id
), attendance AS (
    SELECT attendance_date, employee_id, observed_login_at, 'first_audited_login' AS evidence
      FROM audited
    UNION ALL
    -- A successful sign-in updates this timestamp even if its audit insert fails.
    -- A later login overwrites it, so use it only as evidence for today.
    SELECT b.today_ist, e.id, e.last_login_at, 'latest_saved_login'
      FROM hr.employees e
      CROSS JOIN bounds b
     WHERE e.last_login_at >= b.starts_at AND e.last_login_at < b.ends_at
       AND e.last_login_at >= (b.today_ist::timestamp AT TIME ZONE 'Asia/Kolkata')
       AND e.last_login_at <= CURRENT_TIMESTAMP
       AND NOT EXISTS (
           SELECT 1 FROM audited a WHERE a.employee_id = e.id AND a.attendance_date = b.today_ist
       )
)
SELECT attendance_date, employee_id, observed_login_at AT TIME ZONE 'Asia/Kolkata' AS observed_login_at_ist, evidence
  FROM attendance
 ORDER BY attendance_date, employee_id;
