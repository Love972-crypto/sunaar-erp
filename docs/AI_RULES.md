# AI Rules

These rules control how AI tools work in this repository.

## Audit First

For non-trivial frontend work, read the existing implementation before editing.
List the affected files and summarize current behavior. Do not change application code during the audit.

## Confirm Before App Code

Application-code changes require explicit user approval for the phase scope.
Governance docs may be updated as setup work, but page/component migrations must be approved.

## Smallest Safe Change

Make the smallest change that completes the approved phase. Avoid broad rewrites, unrelated refactors, or metadata churn.

## Preserve Business Logic

UI refactors must not change:

- API endpoint usage
- Request/response shapes
- Permission checks
- Pagination state contracts
- Validation rules
- Domain calculations

If a migration requires a contract change, stop and ask.

## No Full Rewrite

Migrate page by page. Finish and verify one page before starting the next.

## No Silent Dependencies

Do not install packages without explicit approval. Use existing project patterns first.

## Proof Required

Every phase ends with:

- Checklist status
- Changed files
- Verification steps
- Completion score
- Phase status
