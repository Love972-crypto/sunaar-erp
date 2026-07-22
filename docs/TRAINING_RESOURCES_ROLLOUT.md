# Training & Resources rollout

This module stores its catalogue and engagement history in the additive
`training` PostgreSQL schema. Do not remove that schema during a frontend
rollback; historical sessions are intentionally retained.

## 1. Prepare Drive files

1. A resource may live in any Google Drive account or folder.
2. On each video, PDF, native Google Doc, or Google Slides deck, set **General access** to
   **Anyone with the link** and the role to **Viewer**. Allow viewer downloads.
3. Copy the file's normal Drive share link and paste it into Manage Resources.
   Folder links, domain-only links, and links requiring sign-in are rejected.
4. Convert DOC/DOCX files to a native Google Doc or PDF first. Raw PPT/PPTX
   Drive links remain unsupported; open the deck in Google Slides and paste
   its `docs.google.com/presentation/...` share link instead.
5. Do not replace the bytes behind a published Drive file ID. Archive the old
   resource and publish a new Drive file when content changes. For videos and
   PDFs, the API compares Google's available Last-Modified and size headers.
   Public native Google Docs and Slides do not expose a keyless revision
   identifier, so archive-and-recreate is an administrator policy for those
   resources.

The API checks public sharing and file metadata again before serving a file,
so removing **Anyone with the link** access makes the resource unavailable.
This sharing mode also means anyone who obtains the original Drive link can
open the source outside the ERP; ERP media tickets protect only the ERP route.

## 2. Media-ticket signing

Public Drive share links are fetched through Google's public download/export
URLs, so no Google service account or Drive API key is required. By default,
the API derives a stable, domain-separated media signing key from the existing
strong `JWT_SECRET`. This means older deployments do not need a new environment
variable before videos can play.

An independent override remains available for deployments that want separate
secret rotation. Never commit its value:

```dotenv
TRAINING_MEDIA_TOKEN_SECRET=<optional-independent-random-secret-at-least-32-characters>
```

When set, `TRAINING_MEDIA_TOKEN_SECRET` must be different from `JWT_SECRET`.
An explicitly configured weak, placeholder, or reused value is rejected rather
than silently ignored. Production `CORS_ORIGIN` must include the web origin and
`https://localhost` for the Capacitor Android origin.

The public download/export URLs do not expose Drive's checksum, revision ID, or
video duration. The app uses available filename, MIME, size and Last-Modified
headers for validation; active playback/view tracking remains unchanged.

## 3. Install and migrate

From the deployed revision:

```powershell
cd backend
npm ci
npm run migrate

cd ..\web
npm ci
npm run build
```

The migration creates only schema-qualified `training.*` objects and can be
re-applied safely. The `public` schema is not used for training data.

## 4. Reverse-proxy requirements

The native video URL contains a short-lived, user/content-bound media ticket.
The Node application suppresses access logging for `/api/training/media/*`;
the outer reverse proxy/CDN must also avoid logging the full request URI for
that path (for example, use `access_log off` or a format that omits `$request`
and `$request_uri`).

For `/api/training/media/`:

- preserve the incoming `Range` header and the upstream `206`,
  `Content-Range`, `Accept-Ranges`, and `Content-Length` headers;
- disable response buffering so Drive bytes stream instead of accumulating;
- use a timeout suitable for a four-hour media ticket;
- never cache a response across users.

## 5. Acceptance check

After the backend is deployed and the schema is migrated:

1. Sign in as Super Admin/Admin. From unrelated Drive accounts, validate and
   publish one public-share video, one PDF, one native Google Doc, and one
   Google Slides deck.
2. Confirm an internal staff account can view published resources, Inventory
   can access them, and a vendor is rejected.
3. Seek forward/backward in video and confirm network responses use `206`.
4. Play for 30 seconds, then pause or hide the app; only active playback time
   should be added. For a document, keep at least 50% of the viewer visible for
   30 seconds and then hide it; the report should show about 30 active seconds.
5. Close a browser without ending a session and confirm it becomes `timeout`
   at the last heartbeat after cleanup runs.
6. Filter reports and download the XLSX. Verify the `Summary` and
   `Session Details` sheets and Asia/Kolkata timestamps.
7. Check the web UI at 360, 390, 430, 768, 1024, 1280, and 1440 pixels, then
   run the same viewer checks in the Capacitor Android build.

## Rollback

Roll back only the frontend/backend deployment revision. Leave the additive
`training` schema and its data intact. Re-deploying this revision restores the
module without losing engagement history.
