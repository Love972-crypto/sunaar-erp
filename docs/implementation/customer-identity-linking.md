# Customer identity and auto-linking by mobile number (OB-23)

Owner decision, 20 September 2026, `OWNER_DECISIONS_2026-09-14.md` batch 12.
Written 21 September 2026 by the owner-round CRM group.

> This file is the record of the rule. It is referenced from, not a replacement
> for, `customer-360-audit.md` and the metric dictionary — see **Still to do**
> at the end.

## 1. What identity is

Identity is **showroom + customer ID**. `crm.customers` is already
`UNIQUE (branch_id, cust_id)` and `unique_customer_id` is the stored
`'<branch_id>/<cust_id>'`. One person has one ID per showroom, and every bill
carries a customer ID. None of that changed.

## 2. What is new: the automatic cross-showroom link

The same person is linked **across showrooms automatically, on the MOBILE
NUMBER ALONE**. Never on a name: two people share a surname far more often than
they share a mobile number, and a married name or an initial is not evidence.

The link is **computed on read** (`crmCustomer.linkedIdentity`), so there is no
new table and nothing to keep in step with the nightly sync.

### The mobile rule — one place only

`backend/src/services/mobileIdentity.service.js` is the rule, in JavaScript
(`linkableMobile()`) and in SQL (`linkableMobileSql()`), both derived from one
exported constant so they cannot drift. A number links only when it is:

1. normalised to its **last 10 digits**, and
2. **exactly 10 digits** after that (blank or shorter never links), and
3. **starting 6, 7, 8 or 9** (a real Indian mobile), and
4. **not junk**.

Junk, owner-confirmed 20 September 2026:

| Pattern | Examples | Why |
|---|---|---|
| Every digit the same | `9999999999`, `0000000000`, `8888888888` | Showroom staff type `9999999999` as a placeholder. Linking on it would merge thousands of unrelated customers into one profile. |
| A straight run of digits, up or down | `1234567890`, `0123456789`, `9876543210` | Keyboard filler. The rule also catches the same shape from any start, including the 9→0 / 0→9 wrap. |
| Blank, or shorter than 10 digits | `''`, `98123` | There is nothing to link on. |

A customer whose mobile fails the rule simply **never auto-links**: the profile
stays its own. That is not an error and not a data-quality flag here. Customer
360 says which of the four reasons applies, in words.

`MOBILE_JUNK_PATTERNS` is the one place to extend the list; both the
JavaScript and the SQL forms pick up an addition automatically.

### What this rule is NOT

`crm.valid_mobile()` in `db/crm-schema.sql` additionally rejects any number
that repeats one digit six or more times (`9922000000`, `9182888888`). That is
the **Data Fill Rate scoring** rule (owner, 13 June 2026) and it is
deliberately **not** used for linking: rejecting a real customer's number there
costs a fill-rate point, while rejecting one here would split a real person's
profile in two. The gap hunt found three divergent copies of "a valid mobile"
(`crm.valid_mobile`, the `^[6-9][0-9]{9}$` test in
`db/customer-reference-schema.sql` and in `web/src/pages/crm/CustomerReferences.jsx`,
and the all-same-digit "dummy" filter in `crmDataFill.service.js`); the linking
rule is now one module, and folding the other three into it is listed below.

## 3. The admin override always wins

`crm.customer_link_overrides` (approved OQ-04) gained the entity type
`customer_identity` in `db/migrations/2026_09_25_customer_identity_links.sql`.
No new table.

```
entity_type 'customer_identity'
  entity_key   crm.customers.unique_customer_id of the showroom record
  'unlink'     it stands on its own, whatever the mobile says
  'link'       it belongs with the named customer (a link the mobile does not give)
```

- A record carrying **any** current identity override leaves the automatic
  group; only the override places it.
- Unlike a bill or a Kitty account, an identity link is **not** restricted to
  one showroom — linking across showrooms is its whole purpose.
- A record is never linked to itself.
- Resolution is deliberately **one hop, not a transitive closure**: an
  overridden record is never used as a bridge into a third group. Merging two
  real people is the failure this whole item exists to prevent.
- Customer masters are never merged, never edited and never deleted. Every
  change is one appended, audited row (actor, role, reason, request key), and
  reversing it appends another, so the history keeps both.

## 4. What Customer 360 must say

- When the mobile placed at least one **other** showroom's ID in the profile,
  the profile states it in words: *"These showroom customer IDs were linked
  automatically from the mobile number, not by a person."* A shared family
  number can put two people into one profile, so this is never left implied.
- Every linked showroom is listed with its own customer ID, its own
  "Customer since" date and how it got there (this showroom / linked
  automatically from the mobile number / linked by an administrator).
- An administrator (super_admin, admin — `LINK_OVERRIDE_ROLES`) is offered an
  **Unlink**, behind the app's mandatory-reason dialog. `window.confirm` is
  forbidden in this app.
- An existing override is shown back with its actor and reason.

## 5. Derived facts (OB-18, same owner batch)

- **Customer since** = the date that showroom's customer ID was created — the
  customer's first visit to that showroom. IDs are per showroom, so when
  several are linked the **oldest** creation date leads and each showroom keeps
  its own ID and date below it.
  Basis: `oldest_showroom_customer_id_creation_date_across_linked_ids`.
- **Relationship owner** = the RSO of the **most recent** sale bill or Kitty
  enrolment, shown as "`<name>` · since `<that date>`". The RSO changes from
  bill to bill, so it is never presented as permanent ownership.
  Basis: `rso_of_most_recent_sale_bill_or_kitty_enrolment`.
- **Kitty paid to date** = installment amount × paid installments, over the
  accounts that carry both fields, labelled *"Calculated from installments"*.
  It is never presented as a source figure, and an account missing either field
  contributes nothing rather than a zero.
  Basis: `installment_amount_times_paid_installments`.

## 6. Scope and masking are unchanged

Every record the identity block lists passes the viewer's own
`customerScope` (policy `CUSTOMER_PROFILE_ROLES`, owner decision OQ-05), so the
block can never name a customer the viewer could not already open. Contact
masking below manager is untouched. A branch manager therefore sees only the
linked records of their own showrooms, and "Customer since" leads with the
oldest date **they may see**.

## 7. The admin review list

`GET /api/crm/customers/link-review?type=customer_identity` lists the profiles
the mobile auto-linked **where the names differ clearly**: after upper-casing
and dropping everything but letters, two members are listed only when neither
name contains the other. So "VIPIN" beside "VIPIN KUMAR" is not listed, while
"VIPIN KUMAR" beside "ASHA DEVI" is.

It is a **list only**. Nothing is ever split automatically.

## 8. Proof

| Where | What |
|---|---|
| `backend/test/mobileIdentity.test.js` | Every junk form by name and by literal; the SQL array is exactly the derived junk list. No database. |
| `backend/test/customerIdentityLinks.postgres.test.js` | Two showrooms with one real mobile read as one profile (oldest ID leading); every junk number leaves its profiles standing alone; an admin unlink splits an auto-linked pair and the override wins; a manual link joins records across showrooms; a self-link is refused; role scope and the 403s; no customer master row written. |
| `web/test/customer360-identity.browser.mjs` | The notice, the linked-showroom list, the unlink dialog and its single POST, the placeholder-mobile explanation, and a branch manager with no unlink control, at 1440 and 390. |
| `web/test/customer360.browser.mjs` | "Customer since" leads with the oldest linked ID; the relationship owner and its sub-line. |

A deliberate negative run with the junk rule disabled fails exactly the
"a junk mobile NEVER links" subtest, which is the point of the rule.

## Still to do (outside the CRM group's files on 21-Sep-2026)

1. ~~Register `db/migrations/2026_09_25_customer_identity_links.sql` in
   `backend/db/migrate.js`~~ — **done**, registered immediately after
   `migrations/2026_09_21_customer_link_overrides.sql`. That earlier file was
   also taught (21-Sep-2026) to re-add its two-value `entity_type` CHECK only
   when this file has not already widened it: `migrate.js` has no tracking
   table and re-runs every file in order, so one `customer_identity` row
   otherwise made the whole migration run fail with 23514.
2. ~~Reference this rule from `docs/implementation/customer-360-audit.md` and
   add the bases to the metric dictionary.~~ — **done** 21-Sep-2026: the audit
   file carries a section "Customer identity across showrooms (OB-23)" pointing
   here, and the dictionary carries the rows `customer_identity_link`,
   `customer_since`, `relationship_owner` and `kitty_paid_to_date` with the four
   basis strings.
3. Fold the three divergent "valid mobile" copies onto
   `mobileIdentity.service.js` where they mean "reachable", keeping
   `crm.valid_mobile()` as the separate Data Fill Rate scoring rule it is.
4. Roll the profile TOTALS up across the linked identity (OB-23 point 5):
   lifetime, eligible purchases, category mix, the Bills and Kitty tabs and
   the directory's new-vs-existing figures still cover **this showroom
   record**. The identity block above is the input that makes that possible;
   the rollup itself is a work package of its own, because eligible-purchase
   averages and "last bill" cannot simply be summed.
