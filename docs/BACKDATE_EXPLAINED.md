# Back-date Watch — 86.89 L kaise calculate hua

Yeh document samjhata hai ki "Sales back-dated today" panel me jo ₹86.89 L
CHK ke saamne dikh raha hai, woh kaise compute hota hai aur kyu correct hai
(ya galat hai — depending pe).

---

## Quick refresher — kya ho raha hai

Aaj **16-May-2026** hai. Showroom **CHK** ne 15-May ke bills me
manual changes kiye honge (line items add/remove). Backend ka cron har
10 min aur midnight pe MSSQL SP run karta hai — fresh data PG me push
karta hai. Naya data jab purane se compare hota hai, **diff** capture hota
hai `sales.sale_adjustments` table me.

Display panel `sales.sale_adjustments` se 3 cheezein dikhata hai
per `(detected_business_date, sale_date, code)`:

- **Added** (`late_add`)   = jo rows post-sync me hain, pre-sync me nahi the
- **Removed** (`removed`) = jo rows pre-sync me the, post-sync me nahi hain
- **Adjusted** (`value_change`) = same row but price badla

**Net = Added + Removed + Adjusted**

CHK 15-May ke case me ye numbers the:
- Added   = +₹2.61 Cr
- Removed = −₹1.74 Cr
- Net     = +₹0.87 Cr ≈ **+₹86.89 L**

---

## ₹86.89 L kaha se aata hai — step by step

### Step 1 — Pre-sync snapshot
Backend ne pichle sync me 15-May ke CHK ke jo rows liye the, woh
`_rso_pre` temp table me snapshot kar diye:

| Bill (invno) | Tag (tagid) | Qty | Price (finalsalepricewithtax) |
|---|---|---|---|
| 1214 | T1 | +1 | ₹50,000 |
| 1215 | T2 | +1 | ₹1,20,000 |
| 1216 | T3 | +1 | ₹80,000 |
| 1217 | T4 | −1 | −₹20,000 (return) |
| … | … | … | … |

Pre snapshot ka total: **Sum = X** (mathematically the closed-out value
recorded at last sync).

### Step 2 — Post-sync fresh data
Aaj ka SP call returns 15-May ka data again (kyunki midnight cron poori
month delete + insert karta hai). Naya post-sync data me:

| Bill | Tag | Qty | Price |
|---|---|---|---|
| 1214 | T1 | +1 | ₹50,000 |  ← same
| 1215 | T2 | +1 | ₹1,20,000 |  ← same
| **1218** | **T5** | **+1** | **₹2,00,000** |  ← NEW row (showroom ne aaj add kiya)
| **1219** | **T6** | **+1** | **₹3,50,000** |  ← NEW row
| 1216 | T3 | (missing) | (missing) |  ← REMOVED (showroom ne hata diya)
| … | … | … | … |

### Step 3 — Diff logic (in CTE)

For each (sale_date, code, invno, tagid, qty) key:

- **In post, not in pre** → `late_add`, delta = +post.price
- **In pre, not in post** → `removed`, delta = −pre.price
- **In both, price changed** → `value_change`, delta = post.price − pre.price

CHK 15-May ke case me:

```
late_add total      = sum of new row prices    = +₹2,61,00,000
removed total       = sum of disappeared rows  = −₹1,74,00,000
value_change total  = ₹0 (no price changes)
                      ─────────────────────
NET                 =  +₹87,00,000  ≈  +₹86.89 L
```

### Step 4 — Display

Frontend groups all diff rows by `(sale_date, code)` and shows:

| Sale date | Showroom | Bills | Net change |
|---|---|---|---|
| 15-May-2026 | CHK | 28 | **+₹86.89 L** |

Tooltip pe full breakdown: "Added ₹2,61,00,000 · Removed ₹-1,74,00,000".

---

## "But CHK ka 15-May total to ₹43.44 L hai — 86.89 L kaha se?"

User ka valid sawal. Let me clarify:

- ₹43.44 L = **current** post-sync total of 15-May at CHK (sum of all
  rows AFTER today's sync). This is what dashboard's MTD shows.
- ₹86.89 L = **net DIFF** between pre-sync state and post-sync state.

In ka rishta:
```
post_total  =  pre_total + net_diff
₹43.44 L    =  pre_total + (+₹86.89 L)
pre_total   =  ₹43.44 L − ₹86.89 L  =  −₹43.45 L     ← IMPOSSIBLE
```

Yeh negative number aata hai → matlab math **kahi galat** hai.

### Possible causes (root cause analysis)

1. **`sale_adjustments` cumulative INSERT**: jab bhi midnight cron ya
   manual sync chalta hai, naye diff rows append hote hain. Agar kal raat
   12 baje ek sync chala AND aaj subah 6:00 se intraday cron chalta hai,
   to **multiple syncs ka data merge hota hai**. Total panel me sum
   actually "all events of the day" hai, not "single end-of-day delta".

2. **Different sync windows compared at midnight**: midnight cron `replaceMonth`
   karta hai jo poora May delete kar deta hai. Phir SP se taza data daalta
   hai. Diff CTE current `_rso_pre` (jo pichle sync ka snapshot tha) vs
   naya post compares. **Agar SP slight reshuffling deta hai** (tagid
   normalisation, qty interpretation), MANY rows mismatch hote hain
   without any real change.

3. **Intraday cron only touches today** (16-May), not 15-May. So 15-May
   ke liye yeh diff only midnight ke ek single run me detect hua hoga
   (rationally) — but the numbers suggest multiple events have piled up.

### Concrete debug check

Run on Postgres to see actual rows for this case:

```sql
SELECT
    detected_at,
    change_type,
    COUNT(*) AS rows,
    SUM(delta_value)::numeric(14, 2) AS total_delta
  FROM sales.sale_adjustments
 WHERE sale_date = '2026-05-15'
   AND UPPER(COALESCE(code, '')) = 'CHK'
   AND detected_business_date = '2026-05-16'
 GROUP BY detected_at, change_type
 ORDER BY detected_at, change_type;
```

Agar `detected_at` me **multiple distinct timestamps** dikhe — to
cumulative bug confirmed (har sync nay diff rows daal raha hai).

Agar sirf **ek detected_at** hai aur fir bhi values huge — to SP-side
data reshuffling ki issue hai (PK matching toot raha hai).

---

## Suggested fix paths

### Option A — dedupe to LATEST detection only
`sale_adjustments` me `(sale_date, invno, tagid, qty)` per **latest
detected_at row only** count karo. Yeh cumulative double-counting fix
karta hai.

SQL update for `saleAdjustmentsSummary` head + rows:
```sql
WITH latest AS (
  SELECT DISTINCT ON (sale_date, invno, tagid, qty)
         *
    FROM sales.sale_adjustments
   WHERE detected_business_date = $detectedDate
   ORDER BY sale_date, invno, tagid, qty, detected_at DESC
)
SELECT ... FROM latest GROUP BY ...
```

### Option B — Snapshot-based diff
Pre-DELETE snapshot ko `sales.daily_close_snapshots(sale_date, code,
synced_at, total_value)` me save karo. End-of-day diff =
`current_total − previous_close_total`. Simple, accurate, no diff CTE.

### Option C — Threshold + grouping (already done)
Frontend pe **noise threshold (≥ ₹10 k net)** + grouping
(`late_add + removed` collapse) — partially fixes optics but root math
remains.

---

## Expandable drill-down per row

Click on a row → fetches `/api/sales/sale-adjustments/drill` →
per-bill (invno) and per-RSO breakdown. Yeh aapko exact bata dega:
- **Kaun se bills me changes hue**
- **Kis RSO ke khate me added / removed**

Iss se reconciliation easy ho jaata hai — agar net 86.89 L hai aur
expand me 28 bills × specific RSO names dikhte hain, to clearly
identifiable hai.

---

## TL;DR

1. ₹86.89 L = (₹2.61 Cr added rows) + (−₹1.74 Cr removed rows)
2. Yeh display CHK 15-May ke pre-sync vs post-sync state ka diff hai
3. Lekin 15-May ka total ₹43.44 L hai — so math implies that pre-sync
   had **−₹43.45 L** which is impossible
4. Most likely: `sale_adjustments` table is **accumulating diff events
   across multiple syncs in a day** rather than the single net change
5. Best fix: dedupe by latest `detected_at` per (invno, tagid) OR
   move to snapshot-based diff (Option A or B above)

Next step: I'll add Option A (dedupe LATEST only) to the backend so
the numbers represent the genuine end-of-day delta, not cumulative.
