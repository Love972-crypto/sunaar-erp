# MSSQL Server Change Runbook

> File name `mysql.md` user request ke hisaab se rakha gaya hai. Project me
> actual source **Microsoft SQL Server / MSSQL** hai, MySQL nahi.
>
> Goal: SQL Server/JewelDB ka server change hone ke baad Sunaar ERP ko safely
> naye server se connect karna, permissions verify karna, backend restart
> karna, aur data pipelines smoke-test karna.

---

## Step 0 - Pehle ye details collect karo

Koi change karne se pehle ye values note karo:

| Item | Example / Current | Kahan milega |
|---|---|---|
| SQL VM machine name | `sunaar-kho` | Tailscale dashboard / VM name |
| SQL VM Tailscale IP | `***REDACTED***` | Tailscale machine row |
| SQL DNS name | `***REDACTED***` | Tailscale MagicDNS |
| SQL database | `jeweldb` | SSMS |
| SQL app login | `report_user` | `backend/.env` ka `SQL_USER` |
| SQL port | `1433` | SQL Server Configuration Manager |
| Backend app VM | production API VM/VPS | hosting panel / PM2 |
| Backend app folder | example: `/opt/sunaar-erp/backend` | VM par deployment folder |
| Process manager | PM2 / systemd / manual Node | VM par `pm2 list` ya service list |

Rule: passwords/secrets ko repo, screenshots, chat, ya docs me paste mat karo.

---

## Step 1 - Samjho current app ka flow

Sunaar ERP ka backend MSSQL ko yahan se connect karta hai:

```txt
backend/src/config/mssql.js
```

Is file me values direct hardcode nahi hain. Ye `.env` se aati hain:

```env
SQL_SERVER=
SQL_DATABASE=
SQL_USER=
SQL_PASSWORD=
SQL_PORT=1433
SQL_ENCRYPT=false
SQL_TRUST_CERT=true
SQL_REQUEST_TIMEOUT_MS=600000
```

MSSQL data live reports aur sync pipelines dono ke liye use hota hai:

- Stock: `SP_StockReportsAllBranchsInHo`
- Payments: `sp_PaymentWiseCollection`
- Collections: `SP_RSO_Daily_Performance`
- Sales: `SP_GetTagWiseSaleDetailsHo`
- CRM: `SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO`
- Previous FY summary: `SP_SaleSummaryPrevious_Financial_Year_Report`
- Kitty: `SP_RSO-Wise-New-AND-PreMatured-Reports_HO`
- GEP issued ledger: `temp_sp`

Isliye sirf login screen chalna enough nahi hai. Reports + sync logs bhi verify
karne hain.

---

## Step 2 - SQL Server VM par Tailscale verify karo

Ye steps **SQL Server wali VM** par karne hain.

1. VM me RDP/login karo.
2. Tailscale app open karo.
3. Confirm karo machine online hai.
4. Machine ka Tailscale IP note karo, example:

```txt
***REDACTED***
```

5. Tailscale dashboard me jao:

```txt
https://login.tailscale.com/admin/machines
```

6. `sunaar-kho` machine ke liye check karo:

- Machine approved hai.
- Last seen recent hai.
- Key expiry disabled/reasonable hai production ke liye.
- MagicDNS enabled hai, agar DNS name use karna hai.

7. SQL VM par PowerShell me run karo:

```powershell
tailscale status
tailscale ip -4
```

Expected:

- `tailscale status` me backend VM/VPS visible ho.
- `tailscale ip -4` wahi IP de jo dashboard me dikh raha hai.

---

## Step 3 - SQL Server service aur TCP/IP enable karo

Ye steps **SQL Server wali VM** par karne hain.

1. Start menu me open karo:

```txt
SQL Server Configuration Manager
```

2. Left side:

```txt
SQL Server Network Configuration
  -> Protocols for MSSQLSERVER
```

Ya agar named instance hai:

```txt
SQL Server Network Configuration
  -> Protocols for <INSTANCE_NAME>
```

3. `TCP/IP` ko `Enabled` karo.
4. `TCP/IP` par double click karo.
5. `IP Addresses` tab me jao.
6. Bottom me `IPAll` section dhoondo.
7. Set karo:

```txt
TCP Dynamic Ports = blank
TCP Port          = 1433
```

8. SQL Server service restart karo:

```txt
SQL Server Services
  -> SQL Server (MSSQLSERVER)
  -> Restart
```

Named instance ho to us instance ko restart karo.

---

## Step 4 - Windows Firewall me port 1433 allow karo

Ye steps **SQL Server wali VM** par karne hain.

1. Open:

```txt
Windows Defender Firewall with Advanced Security
```

2. Left side:

```txt
Inbound Rules
```

3. Right side:

```txt
New Rule
```

4. Select:

```txt
Rule Type: Port
Protocol: TCP
Specific local ports: 1433
Action: Allow the connection
Profile: Domain, Private
Name: Allow SQL Server 1433 from Tailscale
```

5. Better security ke liye rule properties me jao:

```txt
Scope
  -> Remote IP address
```

Allow only Tailscale range ya specific backend VM IP:

```txt
100.64.0.0/10
```

Ya more strict:

```txt
<backend VM ka Tailscale IP>
```

---

## Step 5 - SSMS me JewelDB verify karo

Ye steps **SQL Server wali VM** par SSMS me karne hain.

1. Open:

```txt
SQL Server Management Studio
```

2. Admin/sysadmin login se connect karo.
3. Confirm database exists:

```sql
SELECT name FROM sys.databases WHERE name = 'jeweldb';
```

4. Confirm stored procedures exist:

```sql
USE [jeweldb];

SELECT name
FROM sys.procedures
WHERE name IN (
    'SP_StockReportsAllBranchsInHo',
    'sp_PaymentWiseCollection',
    'SP_RSO_Daily_Performance',
    'SP_GetTagWiseSaleDetailsHo',
    'SP_SaleSummaryPrevious_Financial_Year_Report',
    'SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO',
    'SP_RSO-Wise-New-AND-PreMatured-Reports_HO',
    'temp_sp'
)
ORDER BY name;
```

Expected: app ke required procedures yahan visible hone chahiye.

---

## Step 6 - `report_user` login/user verify karo

Ye steps **SQL Server wali VM** par SSMS me admin login se karne hain.

Check login:

```sql
SELECT name, type_desc, is_disabled
FROM sys.sql_logins
WHERE name = 'report_user';
```

Check database user:

```sql
USE [jeweldb];

SELECT name, type_desc
FROM sys.database_principals
WHERE name = 'report_user';
```

Agar login/user missing hai, DBA/admin se create karvao. Example:

```sql
USE [master];

CREATE LOGIN [report_user]
WITH PASSWORD = '<strong-password-here>',
     CHECK_POLICY = ON,
     CHECK_EXPIRATION = OFF;

USE [jeweldb];

CREATE USER [report_user] FOR LOGIN [report_user];
```

Agar login exists but database user mapping broken hai:

```sql
USE [jeweldb];

ALTER USER [report_user] WITH LOGIN = [report_user];
```

Password app ke `backend/.env` me same hona chahiye.

---

## Step 7 - MSSQL execute permissions dobara lagao

Server change/restore ke baad grants missing ho sakte hain. Repo me ready file:

```txt
backend/db/mssql-grants.sql
```

Recommended permission:

```sql
USE [jeweldb];

GRANT EXECUTE ON SCHEMA::dbo TO [report_user];
```

Isse current aur future dbo stored procedures execute ho paayenge.

Least-privilege chahiye to individual grants:

```sql
USE [jeweldb];

GRANT EXECUTE ON [dbo].[SP_StockReportsAllBranchsInHo] TO [report_user];
GRANT EXECUTE ON [dbo].[sp_PaymentWiseCollection] TO [report_user];
GRANT EXECUTE ON [dbo].[SP_RSO_Daily_Performance] TO [report_user];
GRANT EXECUTE ON [dbo].[SP_GetTagWiseSaleDetailsHo] TO [report_user];
GRANT EXECUTE ON [dbo].[SP_SaleSummaryPrevious_Financial_Year_Report] TO [report_user];
GRANT EXECUTE ON [dbo].[SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO] TO [report_user];
GRANT EXECUTE ON [dbo].[SP_RSO-Wise-New-AND-PreMatured-Reports_HO] TO [report_user];
GRANT EXECUTE ON [dbo].[temp_sp] TO [report_user];
```

Note: agar koi stored procedure drop + recreate hota hai, individual grant dobara
lag sakta hai. Schema-level grant safer hai.

---

## Step 8 - `report_user` se SP smoke test karo

SSMS me `report_user` ke permission context me test karo:

```sql
USE [jeweldb];

EXECUTE AS USER = 'report_user';

EXEC [dbo].[SP_StockReportsAllBranchsInHo];

EXEC [dbo].[sp_PaymentWiseCollection]
    @FromDate = '01/06/2026',
    @ToDate = '01/06/2026';

EXEC [dbo].[SP_RSO_Daily_Performance]
    @FromDateInput = '01/06/2026',
    @ToDateInput = '01/06/2026';

EXEC [dbo].[SP_GetTagWiseSaleDetailsHo]
    @DateFrom = '01/06/2026',
    @DateTo = '01/06/2026';

EXEC [dbo].[SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO]
    @DateFrom = '01/06/2026',
    @DateTo = '01/06/2026';

EXEC [dbo].[SP_RSO-Wise-New-AND-PreMatured-Reports_HO]
    @FromDateInpuT = '01/06/2026',
    @ToDateInput = '01/06/2026',
    @PreMaturedINSTNO = 6;

REVERT;
```

Expected:

- Permission error nahi aana chahiye.
- `Could not find stored procedure` nahi aana chahiye.
- Rows 0 bhi aa sakti hain agar date me data nahi hai, but procedure execute
  hona chahiye.

---

## Step 9 - Backend VM se SQL VM network test karo

Ye steps **backend/API wali VM** par karne hain.

### Linux VM

```bash
tailscale status
tailscale ping sunaar-kho
tailscale ping ***REDACTED***
nc -vz ***REDACTED*** 1433
```

Agar `nc` installed nahi hai:

```bash
timeout 5 bash -c '</dev/tcp/***REDACTED***/1433' && echo "open" || echo "closed"
```

### Windows VM

```powershell
tailscale status
tailscale ping sunaar-kho
Test-NetConnection ***REDACTED*** -Port 1433
```

Expected:

```txt
TcpTestSucceeded: True
```

Agar DNS fail ho raha hai but IP connect ho raha hai, backend `.env` me DNS ke
bajay Tailscale IP use kar sakte ho.

---

## Step 10 - Backend `.env` update karo

Ye steps **backend/API wali VM** par karne hain.

App folder me jao. Example:

```bash
cd /opt/sunaar-erp/backend
```

Ya Windows/local path:

```powershell
cd "D:\Apps\Sunaar The Jeweller ERP\backend"
```

Open `.env`:

```txt
backend/.env
```

MSSQL section update karo:

```env
SQL_SERVER=***REDACTED***
SQL_DATABASE=jeweldb
SQL_USER=report_user
SQL_PASSWORD=<actual-password>
SQL_PORT=1433
SQL_ENCRYPT=false
SQL_TRUST_CERT=true
SQL_REQUEST_TIMEOUT_MS=600000
REPORT_STOCK_CACHE_MS=300000
```

Alternative agar MagicDNS working hai:

```env
SQL_SERVER=***REDACTED***
```

Rule:

- `.env` ko git me commit mat karo.
- Password chat/docs me mat paste karo.
- PostgreSQL `DB_HOST/DB_PORT/DB_NAME` tabhi change karna jab Postgres server
  bhi change hua ho. MSSQL server change ke liye sirf `SQL_*` values usually
  enough hain.

---

## Step 11 - Backend restart karo

### Agar PM2 use ho raha hai

```bash
pm2 list
pm2 restart <app-name-or-id> --update-env
pm2 logs <app-name-or-id> --lines 100
```

Expected logs:

```txt
MSSQL target: ***REDACTED***:1433 / db=jeweldb
MSSQL pool ready
```

### Agar systemd service use ho rahi hai

```bash
sudo systemctl status sunaar-erp
sudo systemctl restart sunaar-erp
sudo journalctl -u sunaar-erp -n 100 -f
```

### Agar local/dev run hai

```bash
cd backend
npm run dev
```

Expected logs me target naya server hona chahiye. Agar old server dikh raha hai,
process ne old env pakda hua hai; restart/update-env dobara karo.

---

## Step 12 - Backend se direct MSSQL smoke test karo

Backend folder me run karo:

```bash
node --input-type=module -e "import 'dotenv/config'; import { getPool } from './src/config/mssql.js'; const pool = await getPool(); const r = await pool.request().query('SELECT DB_NAME() AS db_name, @@SERVERNAME AS server_name'); console.log(r.recordset); process.exit(0);"
```

Expected:

- `db_name` = `jeweldb`
- connection timeout nahi
- login failed nahi

Agar yahan pass hai, Node backend MSSQL tak pahunch raha hai.

---

## Step 13 - App/API smoke test karo

1. Backend health:

```bash
curl http://localhost:5000/api/health
```

2. Browser me app open karo.
3. Super Admin se login karo.
4. Reports me ye test karo:

- Stock All Branches
- Payment-wise Collection for 1 day
- Tag-wise Sale Details for 1 day
- New Customer Date-wise for 1 day
- RSO Daily Performance for 1 day

Expected:

- UI 500 error nahi dikhaye.
- Backend logs me SP call dikhe:

```txt
SP <procedure-name> <n> rows <ms> ms
```

---

## Step 14 - Sync pipelines check karo

MSSQL server change ke baad ye tables/logs verify karo PostgreSQL me:

```sql
SELECT * FROM sales.sync_log ORDER BY started_at DESC LIMIT 10;
SELECT * FROM payments.sync_log ORDER BY started_at DESC LIMIT 10;
SELECT * FROM crm.sync_log ORDER BY started_at DESC LIMIT 10;
SELECT * FROM collections.sync_log ORDER BY started_at DESC LIMIT 10;
SELECT * FROM kitty.sync_log ORDER BY started_at DESC LIMIT 10;
```

Check:

- Latest rows `success` / `ok` hain.
- `sp_rows` expected range me hai.
- `error` empty hai.

Manual current sync APIs app me admin-only routes se available hain:

- `/api/sales/sync-current`
- `/api/payments/sync-current`
- collections/kitty/CRM crons boot/intraday se run hote hain

Heavy full backfill immediately mat chalao. Pehle 1 day / current month smoke
green karo.

---

## Step 15 - Agar downtime gap tha to recovery karo

Agar SQL server change ke time kuch hours/days sync miss hua:

1. Gap dates note karo.
2. Pehle reports se same date range test karo.
3. Then targeted sync run karo:

- Sales: affected month/day
- Payments: affected month/day
- CRM: affected date range/month
- Collections: affected month
- Kitty: affected month

CRM ke liye existing helper:

```bash
cd backend
node scripts/recover-crm.mjs 2026-06
```

Payments/sales ke liye admin UI/API se current/month sync run karo. Full
multi-year backfill tabhi chalao jab specifically required ho.

---

## Step 16 - Final validation checklist

Mark each item before saying setup complete:

```txt
[ ] SQL VM Tailscale online
[ ] Backend VM Tailscale online
[ ] Backend VM -> SQL VM port 1433 reachable
[ ] SQL Server TCP/IP enabled
[ ] SQL Server service restarted after TCP/IP change
[ ] Windows Firewall allows TCP 1433 from backend/Tailscale
[ ] `jeweldb` database exists
[ ] Required stored procedures exist
[ ] `report_user` login exists and is enabled
[ ] `report_user` mapped to `jeweldb`
[ ] EXECUTE grant applied
[ ] SP smoke test passes as `report_user`
[ ] backend/.env has new `SQL_SERVER`
[ ] backend restarted with `--update-env` or equivalent
[ ] Logs show new MSSQL target
[ ] Node direct MSSQL test passes
[ ] Reports UI works for 1-day tests
[ ] Sync logs show latest success/ok
```

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| DNS resolve fail for `sunaar-kho.tail...` | Tailscale MagicDNS not active / backend not in tailnet | Use Tailscale IP in `SQL_SERVER`, fix MagicDNS later |
| `TcpTestSucceeded: False` | Firewall, SQL TCP/IP disabled, service not listening, Tailscale route issue | Steps 2-4 redo |
| `Login failed for user report_user` | Wrong password, disabled login, SQL auth disabled, user not mapped | Step 6 redo |
| `Could not find stored procedure` | Proc missing or no permission metadata visible | Step 5 and Step 7 redo |
| `The EXECUTE permission was denied` | Grant missing | Run `GRANT EXECUTE...` |
| App still hits old server | Backend process has old env | `pm2 restart <app> --update-env` |
| SP timeout | Network slow or stored proc slow | Test same SP in SSMS, check SQL load, keep `SQL_REQUEST_TIMEOUT_MS=600000` |
| 0 rows but no error | Date range has no upstream data or SP source missing | Test known date in SSMS |
| Stock report cached old result | In-memory stock cache | Restart backend or wait `REPORT_STOCK_CACHE_MS` |

---

## End state

Setup tab complete maana jayega jab:

1. Backend logs me new MSSQL target dikh raha ho.
2. Direct Node MSSQL smoke test pass hai.
3. Super Admin reports 1-day test pass hai.
4. Sales/payments/CRM/collections/kitty latest sync logs me success/ok hai.
5. Tailscale dashboard me SQL VM aur backend VM dono online/recent last seen hain.

