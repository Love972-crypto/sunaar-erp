# Floor Manager migration — the three who need a decision

The owner's sheet listed **13** Floor Managers. Checked against the live
database on **2026-09-07**:

| | Count | What happens |
|---|---|---|
| Ready to migrate | **10** | `backend/scripts/migrate-floor-managers.mjs --apply` moves them |
| Need a decision | **3** | Nothing automated. This document. |

`migrate-floor-managers.mjs` deliberately does **not** touch these three — its
pre-flight rejects any emp_code that is not an `hr.staff` floor_manager row, so
adding them to the `EMAILS` map would only make the script refuse to run.

Also confirmed: every floor_manager in the database appears on the sheet. There
is nobody the sheet missed.

---

## 1. Manjeet Kaur — 618 — already has a login, wrong role

She is **not** new and **not** in `hr.staff`. She already exists as a login
account, and the email on the sheet is the one already on her account:

```
hr.employees id 231 · emp_code 618 · Manjeet Kaur
role 'user' (RSO) · DLK (branch_id 27, branch_ids [27]) · active
email ***REDACTED***          <- exactly what the sheet gives
```

So there is no new account to create and no email to add. The only thing that
differs from the sheet is her **role**: the system has her as an RSO, the sheet
counts her as a Floor Manager.

### ⚠ Why this is not a one-word change

Changing `user` → `floor_manager` moves money in two directions at once:

- **She starts earning Floor Manager incentive.** `computeStaffPayout` builds
  the `floor_manager` roster from `hr.employees WHERE role='floor_manager'`
  UNION `hr.staff WHERE staff_role='floor_manager'`. The moment her role flips
  she joins that roster and is paid under the DLK floor-manager slabs.
- **She stops being an RSO.** Role `'user'` is what marks an RSO throughout the
  app. `branchScope()` narrows a `'user'` to their own `emp_code` on sales rows;
  the RSO incentive engine, RSO targets, scoring and the Sales pages all key off
  it. After the change she is no longer counted anywhere as an RSO — including
  any RSO incentive she is currently owed.

Whether that is right depends on what she actually does on the floor. **This is
the owner's call, not a technical one.**

### If the owner confirms she is a Floor Manager

Do it from **Organisation → Users → edit Manjeet Kaur → Role = Floor Manager**.
The Users page now offers that role, keeps her emp_code and branch, and leaves
her existing password alone (she keeps logging in as she does today — she is
*not* reset to `***REDACTED***`).

Before flipping the role, note her current RSO incentive figure for the open
month so nothing is lost silently. After flipping, check
**Performance → Incentive → Floor Manager** shows 11 people instead of 10.

### If she should stay an RSO

Nothing to do. Drop 618 from the Floor Manager list.

---

## 2 & 3. Jayant Kumar — 624, and Nikhil Sharma — 625

Neither exists anywhere in the database — not in `hr.employees`, not in
`hr.staff`. They are genuinely new people.

```
624 · Jayant Kumar  · ***REDACTED***   -> not found
625 · Nikhil Sharma · ***REDACTED***  -> not found
```

**Missing information: which showroom each belongs to.** The sheet gives code,
name and email but no branch, and a login account cannot be created without one
— `hr.employees.branch_id` is `NOT NULL`, and `branch_ids` is what every
branch-scoped page reads. An account created without the right branch logs in
fine and then shows **empty pages with no error**, which is the worst possible
failure to debug.

### How to add them, once the showroom is known

**Organisation → Users → Add Staff**, one each:

| Field | Value |
|---|---|
| Employee Code | `624` / `625` |
| Name | Jayant Kumar / Nikhil Sharma |
| Email | `***REDACTED***` / `***REDACTED***` |
| Password | `***REDACTED***` (they change it on first login) |
| Role | Floor Manager |
| Branch | **the showroom they actually work at** |

Adding them through the Users page is better than a script here: it runs the
same validation as every other account (password policy, email uniqueness across
admins/employees/vendors, the emp_code guard against `hr.staff`), and it sets
`branch_ids` correctly.

They join the Floor Manager incentive roster the moment they are created, so add
them before the month is locked if they are meant to earn for it.

---

## Checking the sheet again

The email `***REDACTED***` for **Nikhil Sharma**, and
`***REDACTED***` for **Vinod Kumar Bhatnagar**, both look like they may
belong to someone else. `***REDACTED***` for **Hansul Swami** is
similar. None of them collide with an existing account, so nothing is broken —
but these are the addresses that will receive password-reset OTPs, so they are
worth a second look before handing out logins.

---

## After everything is done

Run this to confirm the roster is what you expect:

```
Performance → Incentive → Floor Manager
```

- 10 people if only the migration ran
- 11 if Manjeet Kaur was flipped
- 13 if Jayant and Nikhil were added too

If the number is lower than expected, somebody's payout is silently missing —
that is the failure mode this whole migration was built to avoid.
