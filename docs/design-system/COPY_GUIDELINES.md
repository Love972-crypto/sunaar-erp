# COPY_GUIDELINES.md — Text, Tone, Hierarchy

> Copy is UX. A well-chosen word does more than a custom illustration.

---

## Voice

Sunaar's voice is:

- **Direct** — say the thing, don't decorate.
- **Calm** — no exclamation marks, no shouting.
- **Respectful** — the user owns a jewellery business. They know more
  about jewellery than the app. Don't be condescending.
- **Quiet-confident** — premium products don't beg for attention.

**Reference voices to study:**
- Linear (terse, technical, smart)
- Apple Settings (plain, declarative)
- Stripe Dashboard (clear, action-oriented)

**Voices to avoid:**
- "Hey there!" startup-chirpy
- "Oops! Something went wrong 😅" emoji-apologetic
- "Embark on your jewellery journey…" marketing-floral
- "Click here to magically…" salesy

---

## Brand name

The brand is **"Sunaar The Jeweller"** — three words, no punctuation, no
abbreviation.

Acceptable in copy:
- ✓ "Sunaar The Jeweller"
- ✓ "Sunaar" (when context is already clear, e.g., already on the site)

Forbidden:
- ✗ "Sunaar." (no trailing dot)
- ✗ "Sunaar Atelier" / "Heritage Atelier"
- ✗ "STJ" (no acronym)
- ✗ "S" / "S." / monogram references

Rendering: pure Oswald typography. See [VISION.md](VISION.md#design-direction).

---

## Headings & titles

| Level | Use | Example |
|---|---|---|
| Page title | One per page, top of content | "Sales Dashboard" |
| Section title | Groups related content | "This Month's Performance" |
| Card title | Inside a card | "Top Categories" |
| Table caption | Describes the table | (often visually hidden) |

Style:
- **Sentence case** for page titles ("Sales dashboard"), **Title Case**
  for section / card titles ("Top Categories"). Pick one project-wide
  and stick to it.
- Currently: **Title Case for all titles**. Consistency > preference.
- Never end a title with a period.
- Keep titles ≤ 40 characters. Longer = it's not a title.

---

## Labels

Form labels, table headers, KPI labels — these use **uppercase + 0.08em
letter-spacing** (`--ls-label`).

- ✓ `THIS MONTH`, `BRANCH`, `CATEGORY MIX`
- ✗ `This Month`, `Branch` (uppercase is the convention here)

Keep labels short (1–3 words). If you need more, the label is
explaining a concept, not naming a field — move the explanation to
helper text below.

---

## Button labels

Use **verb + noun**:

- ✓ "Save changes"
- ✓ "Add customer"
- ✓ "Export CSV"
- ✓ "Sign in"
- ✗ "Submit" (too generic)
- ✗ "OK" / "Done" (only acceptable on dismiss / non-destructive
  acknowledgments)

Destructive actions name the destruction:

- ✓ "Delete branch"
- ✓ "Void invoice"
- ✗ "Yes" / "Confirm"

Loading state: use **active voice**:

- ✓ "Saving…"
- ✓ "Sending OTP…"
- ✗ "Loading…" (too generic)

---

## Helper text

Below a form field, in `--text-soft`. Used for:
- Format hints: "We'll send the OTP to this email."
- Field-level explanations: "Used for tax invoices and exports."

Rules:
- One sentence max.
- No period at the end if it's a sentence fragment ("Used for tax
  invoices"). Period if it's a full sentence.
- Don't repeat the label.

---

## Error messages

See [STATE_PATTERNS.md](STATE_PATTERNS.md#error-state) for state-level
errors. For form field errors:

- **Specific** — say *what* is wrong.
- **Actionable** — say *what to do*.
- **Calm** — no blame, no exclamation.

Examples:

| Bad | Good |
|---|---|
| "Invalid email" | "Enter a valid email address" |
| "Required" | "Customer name is required" |
| "Wrong" | "OTP must be 6 digits" |
| "Server error 500" | "Something went wrong. Try again or contact support." |

---

## Empty state copy

See [STATE_PATTERNS.md](STATE_PATTERNS.md#empty-state). Quick recap:

- ✓ "No invoices this month yet"
- ✓ "No matches for 'diamond ring 1ct'"
- ✗ "No data found"
- ✗ "Empty"

---

## Numbers, dates, currency

### Currency

- Indian rupee: `₹` symbol, Indian numbering (`₹1,23,456`).
- Use `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`.
- For large amounts in dense tables: abbreviate (`₹1.23L`, `₹12.4Cr`)
  with full value in tooltip.

### Percentages

- One decimal place: `12.4%`, `−3.2%`.
- ≥ 100%: drop decimal: `124%`, `−105%`.
- Use the **minus sign** `−` (U+2212), not hyphen `-`.

### Dates

- Display: `DD MMM YYYY` — `19 May 2026`.
- Short (in dense tables): `19 May` if year is implied by filter.
- Relative time for recent events: "5 min ago", "2 hours ago",
  "Yesterday", "3 days ago". Switch to absolute after 7 days.

### Time of day

- 24-hour in tables: `14:30`.
- 12-hour in casual contexts: `2:30 PM`.

---

## Tooltips

- One sentence max.
- Reveal on hover (desktop) or long-press (mobile, optional).
- Don't put critical information in tooltips — tooltips are for
  *supplementary* clarification, not primary content.

---

## Confirmation dialogs

Required structure:

```
Title:        Verb + noun ("Delete branch?")
Description:  What will happen, including the entity name in quotes
              ("This will remove "Mumbai Flagship". This cannot be undone.")
Confirm:      The destructive verb again ("Delete")
Cancel:       Always "Cancel" (consistent)
```

Default focus: **Cancel** (safer if user just pressed Enter).

---

## Toasts

- Success: past tense, terse.
  - ✓ "Invoice saved"
  - ✓ "Branch deleted"
  - ✗ "Successfully saved your invoice!"
- Error: blame-free, suggest action.
  - ✓ "Couldn't save. Try again."
  - ✗ "Failed to save invoice. Error 500."

---

## Capitalization

- **Sentence case** for body content, helper text, button labels:
  "Save changes", "We'll send the OTP to your email."
- **Title Case** for page / section / card titles.
- **UPPERCASE** for labels (form labels, table headers, KPI captions).
- **lowercase** for: URLs, route paths in copy, code-like values.

---

## Don't use

- **Emoji** in UI text unless the user explicitly requests it. We
  trust typography to carry tone.
- **Exclamation marks** except in genuine celebration moments (rare).
- **All-caps shouting** (use the label uppercase pattern instead).
- **Marketing-speak**: "powerful", "seamless", "world-class",
  "revolutionary", "next-generation". These are landing-page words.
  We are a dashboard.
- **"Please"** in every error — once or twice is fine, becomes
  saccharine in repetition.
- **"Oops!"** / "Whoops!" / "Uh oh!" — sounds like a startup MVP.

---

## Internationalisation note

Sunaar is currently English-only. When i18n is added:

- All user-facing strings go through a translation function (e.g., `t('sales.dashboard.title')`).
- Avoid concatenating strings — use placeholders (`"{{count}} invoices"`).
- Don't rely on word order being the same across languages.
- Date / currency / number formatting uses `Intl.*` which auto-localizes.

---

## Validation

Before shipping copy:

```
[ ] No emoji unless asked
[ ] No marketing-speak / exclamation marks
[ ] Brand spelled "Sunaar The Jeweller" (three words, no dot)
[ ] Buttons use verb + noun
[ ] Errors are specific + actionable
[ ] Empty states have friendly headline + CTA
[ ] Numbers use Intl.* formatting
[ ] Currency uses ₹ with Indian numbering
[ ] No font references besides Oswald (no "in Italiana" / "Cormorant")
[ ] Capitalization consistent (Title Case titles, UPPERCASE labels)
```
