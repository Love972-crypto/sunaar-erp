const invalidResource = () => { throw new Error('Resource details are incomplete. Reload the resource and try again.'); };

export const trainingViewerResourceId = value => {
    if (!['string', 'number'].includes(typeof value) || !/^[1-9]\d*$/.test(String(value))) return null;
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? String(id) : null;
};

// The public-to-internal-staff resource DTO intentionally omits the admin-only
// revision and source fields. Validate this DTO before any display defaults.
export const decodeTrainingViewerResource = (value, expectedId) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidResource();
    const id = trainingViewerResourceId(value.id);
    if (!id || id !== trainingViewerResourceId(expectedId)
        || !['video', 'pdf', 'document'].includes(value.resourceType)
        || !['draft', 'published', 'archived'].includes(value.status)
        || typeof value.title !== 'string' || !value.title.trim()
        || typeof value.topic !== 'string'
        || !Object.hasOwn(value, 'description')
        || (value.description !== null && typeof value.description !== 'string')
        || !Object.hasOwn(value, 'durationSeconds')
        || (value.durationSeconds !== null && (typeof value.durationSeconds !== 'number'
            || !Number.isFinite(value.durationSeconds) || value.durationSeconds < 0))) return invalidResource();
    return {
        id, type: value.resourceType, title: value.title, topic: value.topic,
        description: value.description, durationSeconds: value.durationSeconds, status: value.status,
    };
};

/* A media URL is usable only at the configured API's own media endpoint:
   same origin as the resource's document URL, exactly one opaque token
   under <api>/training/media/, and no query, hash or credentials. */
const isTrainingMediaUrl = (url, source) => {
    const marker = '/training/resources/';
    const prefix = source.pathname.slice(0, source.pathname.lastIndexOf(marker));
    const path = `${prefix}/training/media/`;
    return ['http:', 'https:'].includes(url.protocol) && url.origin === source.origin
        && source.pathname.includes(marker) && url.pathname.startsWith(path)
        && Boolean(url.pathname.slice(path.length)) && !url.pathname.slice(path.length).includes('/')
        && !url.search && !url.hash && !url.username && !url.password;
};

export const decodeTrainingViewerTicket = (value, documentUrl, origin, now = Date.now()) => {
    const fail = () => { throw new Error('A valid video link was not returned. Reload the resource and try again.'); };
    if (!value || typeof value.url !== 'string' || typeof value.expiresAt !== 'string'
        || !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= now) return fail();
    let url; let source;
    try { url = new URL(value.url, origin); source = new URL(documentUrl, origin); }
    catch { return fail(); }
    if (!isTrainingMediaUrl(url, source)) return fail();
    return value.url;
};

const CAPTION_LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const CAPTION_LABEL_MAX = 60;

/* Captions are optional (owner OQ-18, 14-Sep-2026). When a caption file
   exists, the media ticket carries it beside the video, served through the
   same ticket mechanism: `captions: { url, srclang?, label? }` (a bare
   `captionsUrl` string is accepted too). The caption URL must pass the same
   media-endpoint rules as the video URL; a root-relative URL resolves against
   the API origin, exactly like the video URL does in api/training.js.
   Missing or invalid captions return null — never an error — so the video
   still plays and the viewer shows "Captions are not available". */
export const decodeTrainingViewerCaptions = (ticket, documentUrl, origin) => {
    const raw = ticket?.captions ?? (typeof ticket?.captionsUrl === 'string' ? { url: ticket.captionsUrl } : null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.url !== 'string' || !raw.url.trim()) return null;
    let url; let source; let page;
    try { page = new URL(origin); source = new URL(documentUrl, page); url = new URL(raw.url.trim(), source); }
    catch { return null; }
    if (!isTrainingMediaUrl(url, source)) return null;
    const srclang = typeof raw.srclang === 'string' && CAPTION_LANGUAGE.test(raw.srclang) ? raw.srclang : 'en';
    const label = typeof raw.label === 'string' && raw.label.trim() && raw.label.trim().length <= CAPTION_LABEL_MAX
        ? raw.label.trim()
        : srclang === 'en' ? 'English' : srclang;
    /* A cross-origin <track> loads only when its <video> asks for CORS. */
    return { url: url.href, srclang, label, crossOrigin: url.origin !== page.origin };
};

export const trainingViewerReturnTo = value => (
    value && value.pathname === '/training'
        && typeof value.search === 'string' && (!value.search || value.search.startsWith('?'))
        && typeof value.hash === 'string' && (!value.hash || value.hash.startsWith('#'))
        ? { pathname: '/training', search: value.search, hash: value.hash }
        : { pathname: '/training', search: '', hash: '' }
);

export const trainingPdfRenderMatches = (completed, requested) => Boolean(completed
    && completed.document === requested.document
    && completed.page === requested.page && completed.zoom === requested.zoom
    && completed.width === requested.width && completed.height === requested.height);
