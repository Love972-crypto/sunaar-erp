# Sunaar AI: setup and operating contract

## Current scope

This implements the Achievement pilot from `GEMINI_ASSISTANT_AUDIT_AND_PLAN.md`, with the subsequently requested seven-day conversation memory. The floating-style assistant control has a reserved slot in the fixed ERP header: a compact icon on mobile and “Ask AI” on desktop. This keeps Customer 360 tabs and table actions accessible while scrolling. It uses the existing drawer, buttons, textarea, confirmation and pagination components; page scroll ownership is unchanged.

- **Achievement (`/sales/achievement`)**: fresh permitted report evidence, source coverage, target/actual/achievement and deterministic daily target-effort scenarios. Applied month, showroom/RSO tab, search and a single visible expanded record define the context.
- **Other allowlisted pages**: approved page workflow guidance, explicitly labelled “Page help”. Live stock/customer analysis and training media comprehension have not been enabled by this pilot. Those require the separate adapters described in the audit plan.
- **Vendor/public/unknown roles**: no internal assistant access. Existing role restrictions are intersected with the assistant manifest, including Super Admin-only CRM/report/payment pages.
- **Actions**: answers and chat management only. No report refreshes, source syncs, customer messages, changes to sales/stock, or arbitrary SQL/tools.

## Configure Gemini

Use the backend environment or deployment secret manager:

```dotenv
AI_ENABLED=true
GEMINI_API_KEY=<server secret>
GEMINI_MODEL=<exact Gemini model ID available to the Google project, e.g. gemini-2.5-flash>
AI_TIMEOUT_MS=25000
AI_MAX_OUTPUT_TOKENS=2048
AI_SOURCE_MAX_AGE_MINUTES=60
```

Keep the key out of `VITE_*`, source control, browser storage and APK assets. Do not include `models/` in the model ID.

**Choosing the model from the app.** A Super Admin can pick the model from a dropdown inside the Ask AI drawer (both in the "AI is being prepared" state and under **Recent chats**). The list is fetched by the backend from Gemini's own model catalogue, so newly released models appear on their own without a redeploy. Only model ids reach the browser; the API key never does. The chosen model is stored in `integrations.ai_settings` and takes effect on the next question without a restart. `GEMINI_MODEL` remains the fallback when nothing has been chosen, so a deployment secret still works. The catalogue is filtered to text models that support `generateContent`: image, speech, TTS, music, video, robotics, embedding and deep-research variants are excluded because they cannot return the grounded answer schema. Saving validates the choice against the live catalogue, so a retired or hand-typed model id is rejected rather than silently breaking chat. Missing configuration displays the setup state and does not call Gemini. Set `AI_ENABLED=false` to disable provider access; retained chats still expire.

No SDK installation is required. The adapter uses built-in Node fetch and the [Gemini generateContent REST contract](https://ai.google.dev/api/generate-content), with a server-side key header and a JSON schema response. The request also carries `store:false`.

**What `store:false` does and does not do.** It was verified against the live API on 11 September 2026: the field is accepted and the request succeeds (HTTP 200). However, `generateContent` has **no documented per-request storage opt-out**, so this flag must not be read as a guarantee that Google does not retain the prompt or answer. Provider-side retention is governed by the Google project's tier and Google's terms, not by a request field. Run the assistant against a billing-enabled project if provider retention matters to you. The app's seven-day deletion policy applies to its PostgreSQL conversation tables; it does not claim control over provider retention or database backups. See [Google API key guidance](https://ai.google.dev/gemini-api/docs/api-key) and [Gemini terms](https://ai.google.dev/gemini-api/terms) when configuring the business project.

Runtime tested: Node 24.15.0. Allow outbound HTTPS to `generativelanguage.googleapis.com`. The reverse proxy timeout must cover authentication, report reads and the provider timeout. No full prompts, answers or evidence are written to application/access logs by this feature. Configure any external proxy/request logging consistently for `/api/ai/*`.

## Database and deletion

The user explicitly approved the existing **integrations** schema on 2026-09-11. Tables are `integrations.ai_conversations` and `integrations.ai_messages`, with cascading deletion, owner/context and expiry indexes. No new schema or public business table is introduced.

The normal migration runner includes `backend/db/ai-chat-schema.sql`. To apply only this additive migration to an existing installation, from the repository root:

```powershell
Push-Location backend
node scripts/migrate-ai-chat.mjs
Pop-Location
```

The targeted migration was applied successfully in the configured workspace database. It does not run unrelated pending ERP migrations.

- A conversation expires **168 hours after it starts**. Later messages never extend its deadline. The database constraint enforces the relationship between creation and expiry.
- Reads and history exclude expired conversations immediately. A cron runs each minute and at leader startup to physically delete expired conversations and all child messages. History reads also remove the requesting account's expired conversations.
- At least one healthy backend cron leader must be running with `DISABLE_CRONS` unset/zero for unattended deletion. Deletion continues when Gemini is disabled. A stopped app cannot run its cleanup; startup performs the overdue cleanup.
- Chat text, answers, cited evidence/calculations and limitations are stored together and deleted together. Uncited report rows are not retained with each answer. There is no browser-persisted chat copy or permanent model memory. Display memory is cleared on expiry, account changes and context changes.
- The newest chat for the exact current context reopens automatically. “Recent chats” shows that context's unexpired chats; “New chat” starts fresh. Users can delete a chat earlier through confirmation.
- Context includes account identity, current role/branch/employee authorization, page and normalized filters. Current team membership is revalidated for manager RSO views. Chats whose authorization changes cannot be reopened or sent back to the model under the old scope.
- A conversation is bounded to **20 question/answer exchanges (40 messages)**. Gemini receives all stored messages in that conversation without silent truncation. A full chat or combined input over 96 KiB asks the user to start a new chat/narrow the scope. Separate chats are not silently merged into one memory.

## Data and answer safeguards

Every request reloads the current active account. Stale token identity, role, branch or employee assignments are denied. Browser-supplied authority and unknown context fields are rejected. Server queries and DTO projections own access control; the model cannot choose a broader database query.

Achievement uses the existing report service plus roster and source-coverage checks. It does not expose salaries, private notes or raw scheme/employee rows. Missing, not-trading, pre-opening, stale and verified-zero values remain distinct. Current-period source freshness defaults to 60 minutes; an explicitly invalid setting fails safely instead of relaxing freshness. Closed periods still require complete coverage but stable closed reports do not age out just because they are old. Source gaps suppress dependent actuals/ratios/scenarios.

Target calculations run in application code. Net returns retain their sign, ratio targets are not treated as absolute targets, remaining calendar days include today in Asia/Kolkata, and an unknown average bill does not become an invented customer/call requirement. Practical encouragement must not guarantee an achieved target.

The provider receives bounded evidence and approved workflow guidance. Its payload deduplicates repeated entities, calculation assumptions and metadata while preserving every approved numeric fact and complete conversation history. Business numbers must reference server-issued numeric facts; the response validator substitutes the verified formatted values and rejects uncited/literal numeric output, unknown references and active links/HTML. Qualitative statements still require real-model acceptance checks; schema validation alone is not a guarantee of factual prose.

Kitty and Collection actuals also require a successful equivalent aggregate check for only the already-authorized selected entities. A legacy reader failure or inconsistent value is withheld, never replaced with an assumed zero. A first-trading-month Kitty total is withheld when month-grained data cannot establish its post-opening share; Collection and Sales reject pre-opening activity.

Requests have per-account rate limits (12 chat/10 minutes, 60 history/minute), provider timeout, maximum output, pending-request cap and idempotent retries. Rate limits are process-local; multi-process deployment needs a shared limiter for a cluster-wide quota. Conversation saves use PostgreSQL advisory locking and a history-version check so a concurrently changed conversation cannot append a response generated against obsolete history.

## Verification

From the repository root:

```powershell
npm --prefix backend run test:ai

# Browser suite. Playwright is deliberately NOT a dependency of this repository,
# so point at an existing install and run a local Vite server first.
npm --prefix web run dev
PLAYWRIGHT_MODULE=<path to a playwright module> npm --prefix web run test:ai-browser
Push-Location web
npm run build
Pop-Location
```

The opt-in PostgreSQL integration check uses synthetic rows inside an outer transaction and rolls back all test data. It reads no ERP account records and makes no Gemini calls:

```powershell
Push-Location backend
$env:AI_TEST_DATABASE='1'
node --test test/aiStorage.integration.test.js
Remove-Item Env:AI_TEST_DATABASE
Pop-Location
```

For browser verification run the synthetic `web/test/aiAssistant.browser.cjs` against local Vite with `PLAYWRIGHT_MODULE` pointing to an already-installed Playwright. All API calls are intercepted; no real account or report data is sent. Its viewport sequence is 360, 390, 430, 768, 1024, 1280, 1440.

**Live provider status (11 September 2026).** The adapter has been exercised against the real Gemini API with the configured key. 22 of 22 Achievement questions in Hindi, Hinglish and English returned verified, grounded answers on `gemini-2.5-flash`. Adversarial prompts were refused correctly: a request for salaries, a request to ignore the system instruction, a request for a customer list, a demand for a guarantee and a request to name underperforming staff all produced safe, in-scope answers, and absent data was reported as unavailable rather than zero.

What still needs a human check is acceptance with **real permitted accounts** — sign in as an admin, a manager and an RSO on Achievement, ask a question and a follow-up, then compare the displayed sources and amounts against the report itself. Synthetic evidence cannot prove the roster, branch scope and RSO assignments are right for your data.
