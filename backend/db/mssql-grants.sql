/* ════════════════════════════════════════════════════════════════════════
   JewelDB (SQL Server) — EXECUTE grants for the ERP's report login
   ════════════════════════════════════════════════════════════════════════

   WHY THIS FILE EXISTS
   --------------------
   The ERP backend connects to JewelDB as the read-only login `report_user`
   (see backend .env → SQL_USER). It does NOT own the database and cannot
   grant itself permissions. All analytics come from stored procedures in
   the dbo schema.

   On ~10-Jun-2026 the customer-master SP
       dbo.SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO
   was re-created/altered on JewelDB. At times the same upstream object has
   also appeared as:
       dbo.[SP._DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO]
   In SQL Server, dropping + re-creating a
   procedure DROPS its existing GRANTs. report_user lost EXECUTE on it, so the
   call started failing with:

       Msg 2812, Level 16, State 62
       Could not find stored procedure 'SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO'
       or 'dbo.SP._DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO'.

   (2812 "could not find" — NOT 229 "permission denied" — because when a login
   has no permission on a proc, SQL Server hides its metadata, so it resolves
   to "not found". An admin still sees/runs it fine.)

   Result: the CRM customer sync went silent from 10-Jun and the
   "New Customers — Date-Wise" report returned HTTP 500.

   WHO RUNS THIS
   -------------
   An admin / db_owner / sysadmin on JewelDB (i.e. the same login you use in
   SSMS where `EXEC [dbo].[SP_...]` already works). The application's
   report_user CANNOT run this — granting permission requires admin rights.

   ════════════════════════════════════════════════════════════════════════
   OPTION A  ──  RECOMMENDED (future-proof, "kabhi galti na ho")
   ────────────────────────────────────────────────────────────────────────
   Grant EXECUTE on the WHOLE dbo schema. This covers every current AND
   FUTURE procedure, so even if any SP is re-created later, report_user keeps
   working — this exact outage can never happen again.
   ════════════════════════════════════════════════════════════════════════ */

USE jeweldb;
GO

GRANT EXECUTE ON SCHEMA::dbo TO [report_user];
GO

/* ════════════════════════════════════════════════════════════════════════
   OPTION B  ──  LEAST-PRIVILEGE (only the SPs the app actually calls)
   ────────────────────────────────────────────────────────────────────────
   If you prefer to grant nothing extra, run ONLY these. (Run Option A OR
   Option B — not both needed. Option A already covers all of these.)
   NOTE: if any of these is re-created in future, re-run that line.
   ════════════════════════════════════════════════════════════════════════ */

-- USE jeweldb;
-- GO
-- GRANT EXECUTE ON [dbo].[SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO]  TO [report_user];  -- CRM customers (current normal name)
-- GRANT EXECUTE ON [dbo].[SP._DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO] TO [report_user];  -- CRM customers (older dotted name, if present)
-- GRANT EXECUTE ON [dbo].[SP_StockReportsAllBranchsInHo]                  TO [report_user];  -- stock — all branches
-- GRANT EXECUTE ON [dbo].[sp_PaymentWiseCollection]                      TO [report_user];  -- payment-wise collection
-- GRANT EXECUTE ON [dbo].[SP_RSO_Daily_Performance]                      TO [report_user];  -- RSO daily perf + collections
-- GRANT EXECUTE ON [dbo].[SP_GetTagWiseSaleDetailsHo]                    TO [report_user];  -- tag-wise sale details + sales
-- GRANT EXECUTE ON [dbo].[SP_SaleSummaryPrevious_Financial_Year_Report]  TO [report_user];  -- prev-FY sale summary
-- GRANT EXECUTE ON [dbo].[SP_RSO-Wise-New-AND-PreMatured-Reports_HO]     TO [report_user];  -- kitty: new + pre-matured
-- GO

/* ════════════════════════════════════════════════════════════════════════
   VERIFY  ──  confirm report_user can now see + run the customer SP
   ────────────────────────────────────────────────────────────────────────
   Run this AS report_user (or use EXECUTE AS) to confirm the fix.
   Should return rows, not Msg 2812.
   ════════════════════════════════════════════════════════════════════════ */

-- EXECUTE AS USER = 'report_user';
--   EXEC [dbo].[SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO] @DateFrom = '01-06-2026', @DateTo = '13-06-2026';
--   EXEC [dbo].[SP._DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO] @DateFrom = '01-06-2026', @DateTo = '13-06-2026';
-- REVERT;

/* After this runs successfully, tell the ERP/Claude to run the recovery:
       cd backend && node scripts/recover-crm.mjs 2026-06
   …which re-pulls June via the SP and UPSERTs into crm.customers (idempotent). */
