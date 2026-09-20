# Training Library — native Figma reference

Verified local slice, 14 September 2026. [Native desktop](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=67-2) and [mobile viewport](https://www.figma.com/design/bSw3PYUgn9EGVOecAeUVT1?node-id=81-210) use synthetic training resources only. This slice accompanies the implemented Library and shared filter alignment. Management, Viewer, Reports and additional Library state references remain tracked work.

## Audit and implementation

Existing Sunaar components, tokens and source screens were inspected first. Existing AppButton, AppInput and attached AppPagination were reused. Missing ResourceCard, ResourceType, AppDropdown and AppSearchBar families were created from source geometry and icons. AppInput gained a Filter context while existing Form variants remained intact. No new application dependency or production data was introduced.

The three equal-width desktop fields are 285.7px wide. All five row controls, including Apply and Refresh, are exactly44px high and share absolute Y319.400024; helper text sits below the Topic field. The native desktop is1440×900, with20 component instances. Mobile uses390×1265 content and a390×900 clipped viewport with17 component instances, stacked44px filter actions and a single-column resource list.

Oswald is the only font in both screens. Three existing variable collections were extended from87 to111 variables and from11 to18 text styles. Semantic surfaces follow the runtime theme. Light/dark variables and geometry bindings are retained; neither a new palette nor a logo was introduced. Existing raw capture surfaces were reconciled with those authored tokens, so this is not a blanket pixel-identity claim across arbitrary content and themes.

## Task Completion Report

- [DONE] Extend source-derived foundations, source icons and shared component states: `figma-training-foundations.json`, `figma-training-resource-type.json`, `figma-training-resource-card.json`, `figma-training-dropdown.json`, `figma-training-input-context.json`, `figma-training-searchbar.json`.
- [DONE] Build native Library desktop/mobile screens with instance properties. Mobile type slots and cloned text/boolean property references were explicitly repaired; long descriptions and duration visibility were inspected. Search clear stays pinned to the field edge on resize.
- [DONE] Compare screenshots and actual control geometry. Default and keyboard-focus card states were inspected; negative-spread CSS shadows needed masked inset native geometry to avoid an exaggerated rendering. See `figma-training-shadow-geometry.json`. Arbitrary wide resizing of that decorative mask needs separate inspection.
- [DONE] Save fresh desktop/mobile/viewport images and remove only the two temporary source capture frames after successful comparison. `figma-training-final-verification.json` records exact removed IDs and final measurements. Source capture IDs are consumed and must not be reused.
- [DONE] Maintain the central `figma-training-state.json` ledger and reusable synthetic capture fixture `web/test/fixtures/figma-capture.jsx`. It intercepts local GET data and rejects writes/external media. No real account storage or customer data is captured.

Completion score:5/5 for this native Library reference slice. Runtime Library and Management behavior, eight-width coverage and model/PostgreSQL evidence are separately recorded in `training-ui-audit.md`; native Figma screenshots do not certify runtime actions or production reconciliation. The full application goal remains active.

Evidence: [desktop](evidence/training-figma-desktop.png), [mobile content](evidence/training-figma-mobile.png), [mobile viewport](evidence/training-figma-mobile-viewport.png), [measurements](figma-training-geometry.json). Verify by opening the linked Figma nodes and checking their component instances, field heights and shared baseline. Runtime screenshots and browser fixtures use360,390,430,768,1024,1280,1440,1920. No new runtime code or business rule was changed by the native Figma construction.

Rollback is limited to this ledger's exact Training-created nodes/variants and fixture additions. Preserve original Form components, all pre-existing pages and concurrent application work; do not reset the worktree.
