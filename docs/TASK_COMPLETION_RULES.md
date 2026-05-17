# Task Completion Rules

Do not claim completion without proof.

## Required Report

Every multi-file or multi-item frontend phase ends with:

```markdown
## Task Completion Report

### Status per checklist item:
- [DONE] Item 1 - proof: file path and line/location
- [NOT DONE] Item 2 - reason: specific blocker or dependency
- [BLOCKED] Item 3 - reason: user input needed

### Changed files:
- path/to/file.ext (new | modified | deleted)

### Verification steps user can run:
1. command or manual check
2. page/viewport check

### Completion score: done/total items
### Phase status: Phase N complete | Phase N partial | Ready for Phase N+1
```

## Status Rules

`DONE` means implemented and verified with specific proof.
`NOT DONE` means in scope but unfinished; include why.
`BLOCKED` means user input or external dependency is needed.

## Changed Files

List every file touched. If a touched file was outside the approved scope, flag it explicitly.

## Verification

Use concrete checks:

- `npm run build`
- visit a route
- check a viewport width
- open a drawer/dropdown
- confirm no horizontal body scroll

Avoid vague phrases such as "tested it".

## Stopping Rule

If completion score is below 100 percent, do not start the next phase unless the user explicitly approves moving on.
