# Compact table recovery visibility

Audit: native Figma source inspection of the synthetic Training Management empty state reproduced an existing shared defect. The compact content viewport is144px on desktop, but `.app-data-table__empty` retains the regular288px minimum. Its title and Add resource action sit below the visible region; checking only identical loading/empty/error heights missed this. At1440, content ended525.4px and the action spanned572.05–608.05px. Error and loading retained206.4px total table height.

Plan within the authorized shared UI scope: preserve legacy and loaded-table paths. Render compact empty content directly inside the canonical fixed state viewport, avoiding both the regular empty minimum and a horizontally scrolling table header. Reuse the same title/message/action contract and attached footer. Scope CSS to compact recovery content. Verify readable text, reachable44px mobile actions, footer separation and identical loading/empty/error geometry at all8 widths, including real Management and the shared fixture. No API/data/pagination logic changes.

Affected files: `web/src/components/shared/AppDataTable.jsx`, `web/src/components/shared/shared.css`, isolated fixtures/tests and this report.

## Task Completion Report — compact recovery slice

- Implemented compact empty guidance as a shared status region inside the existing fixed content viewport. Loaded data, legacy table contracts and pagination calculation remain unchanged.
- Added `web/test/compact-table-states.browser.mjs` and its isolated fixture.48 view/state/width combinations pass across360,390,430,768,1024,1280,1440,1920; both real Management and the shared component prove full title/message/action visibility, actual hit testing, mobile44px actions and attached identical state frames. Long text remains scrollable with a reachable action. No real requests or writes;0 page errors.
- Visually inspected `evidence/compact-management-empty-1440.png` and `evidence/compact-management-empty-360.png`; the message and Add resource button are wholly visible.
- Shared UI regression also passed all8 widths after this change, checkpoint2ce98f, including editable-table focus, compact frames, dropdowns and nested drawers.
- Integrated build checkpoint9cf7dc:725 modules,7.10s PASS includes this correction, Reports/recovered Training CSS, Category Norms/mobile44 and Training session protocol. Wider Viewer/PDF and stock drill work remain separate checkpoints.

Completion score:4/4 for the scoped defect. Evidence: `evidence/compact-table-recovery-browser.json`. Re-run from repository root with fixture Vite5174 and the existing `SUNAAR_QA_NODE_MODULES`: `node web/test/compact-table-states.browser.mjs`. Rollback only the compact branch and its scoped CSS; preserve unrelated work.
