# Training Viewer and PDF UI audit

Scope approved by root on 2026-09-14: Viewer/PDF media UI V1/V2, local model/tests, a Library link return-location prop, and `.training-viewer-page` scoped CSS only. Engagement sessions, API/backend authorization, accounting thresholds, and persistence belong to the independent session work. No dependency, schema, or production mutation is required.

## Source findings and bounded response

| Finding | Evidence / consequence | V1/V2 response |
|---|---|---|
| Resource normalization fills missing type/identity/labels | `normalizeResource({})` becomes a document; a foreign ID could be paired with the requested route's media | Viewer-specific exact ID, type, title, status and nullable fields decode before a resource is accepted |
| Source load lacks an account/resource render boundary | Existing AbortController correctly guards asynchronous writes, but an existing render can retain metadata/source through account scope or route changes | Key the Viewer by canonical actor account/id/role/branches plus route resource; preserve abort checks and never cache document credentials or media tickets |
| PDF render identity differs from requested page | The page label changes before `getPage`/render resolves; the prior bitmap remains | Hide canvas and label the page as loading until document/page/zoom/measured viewport all match the completed render |
| CSS `display:block` defeats canvas `hidden` | No global `[hidden]` rule counteracts the authored canvas display | Add an explicit Viewer-scoped hidden rule; verify computed display and pixels in the browser |
| Toolbar is conditional on successful PDF load | Loading/error removes controls and shifts media height | Always render the disabled toolbar inside the reserved media stage; page count stays unavailable until established |
| Video pending state has no owned feedback | Native video shows no app loading/buffering state; errors remove the whole content group | Keep metadata/media frame and show owned loading/buffering/error/retry feedback; existing event callbacks retain accounting behavior |
| Back discards Library search/type/page | Always navigates to bare `/training` | Library link passes pathname/search/hash; Viewer accepts only the exact Library path and falls back safely |

## Actual source and lifecycle contract

`serializeTrainingResource` returns `id`, `title`, `topic`, `description`, `resourceType`, `durationSeconds`, `status` and metadata. Ordinary internal staff intentionally receive no admin `revision` or Drive source fields. The Viewer decoder therefore does not reuse the stricter management revision decoder. Nullable duration remains unknown; a real zero remains zero. An empty topic is not relabeled as a factual General topic.

Resource metadata permits admin inspection of draft/archived resources; the UI does not expand permissions or invent a published-only metadata gate. Video tickets require a published video and return an API media URL plus expiry. The Viewer accepts only the configured API origin/media route and a valid future expiry. Authenticated PDF/document source continues to use the existing `/training/resources/:id/document` stream and request-lifetime authorization headers. Google documents are exported as PDF by the server; the browser does not fetch arbitrary Drive URLs.

Existing PDF loading task destruction, timeout, render cancellation, and active callbacks are retained. Viewing visibility still uses the existing 50% threshold; first successful render remains the ready callback; retry, error, playback, flush and end callbacks retain their prior roles. None of these UI checks proves accepted engagement time; that protocol has separate tests and ownership.

PDF pages use previous/next navigation and zoom, not operational record pagination. The existing fit-to-page scale and 50–200% relative zoom domain are preserved. The official [PDF.js examples](https://mozilla.github.io/pdf.js/examples/) confirm the asynchronous document/page/render contract and the need to avoid concurrent use of one canvas.

## File plan and CSS boundary

- `TrainingViewer.jsx`: strict metadata/ticket use, actor/resource boundary, source/retry controls, persistent media state surface, safe return context.
- `TrainingPdfViewer.jsx`: completed render identity, source identity, disabled toolbar, truthful page/zoom labels and guarded retry.
- `trainingViewerModel.js`: pure source/identity/return-context rules; tests in `web/test/training-viewer.test.mjs`.
- `TrainingLibrary.jsx`: only the link's return-location state plus its routing hook; no catalogue visual or data behavior changes.
- `training-pages.css`: one explicitly marked additive block containing only `.training-viewer-page` scoped selectors. Existing Library/Manage/Reports/global rules remain byte-for-byte unchanged.
- `web/test/training-viewer.browser.mjs`: synthetic API and tiny real PDF fixture; no live data or services.

Pre-edit CSS is preserved at `evidence/training-pages-before-viewer.css` (SHA256 `bb2e7950fd52ff82b9829e91b0f1ee10b018ff4762bbc0859eb111072b27818f`). `evidence/training-viewer-css-scope.json` records the new hash and proves removing only the owned addition exactly restores the backup. This preserves the previously recovered Training stylesheet.

## Verification

Initial pure checks: 20 passed (five Viewer contract tests plus fifteen existing PDF fit-scale tests). Three affected JSX modules and the stylesheet parse successfully. Browser and integrated build evidence are pending; no full UI completion claim yet.

Planned browser order: 360, 390, 430, 768, 1024, 1280, 1440, 1920. Exercise real two-page PDF navigation/zoom, loading/error/invalid source/retry, disabled controls, computed hidden canvas, delayed page cancellation, delayed metadata/ticket ownership after route/account scope changes, safe Library return filters, all mobile target sizes, media frame geometry, page errors and external request isolation. Root owns the final integrated build and independent shared compact-table correction.

## Explicit follow-up limits

The current PDF canvas is not a full text alternative. A text layer or equivalent accessible content, image-only PDF honesty and source-permitted alternatives need a separate bounded accessibility phase. HiDPI output scaling is also tracked separately; fit scale is currently in CSS pixels. Neither is claimed solved by V1/V2. Native video controls and actual physical Android/WebView behavior remain outside desktop Chrome viewport proof.
