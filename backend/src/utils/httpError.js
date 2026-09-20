/* ───────────────────────────────────────────────────────────────────────
   HTTP error responses that never expose internal error text.

   PostgreSQL, MSSQL and provider errors carry SQL fragments, table and
   constraint names, and (in pg's `detail`) the key values of the rows
   involved, which can be customer mobile numbers. None of that may reach a
   browser, and none of it is written to the server log either.

     4xx (err.status 400-499)  → { message: err.message, code? }
                                 A deliberate, user-facing validation or
                                 access error thrown by our own code.
     transient DB / network    → 503 { message: retry copy, code }
     anything else             → 500 (or an explicit 5xx err.status)
                                 { message: <fallback> }
                                 logged as `<logTag> <code|internal> [frame]`.

   Controllers call sendError(res, err, fallback, logTag) from their catch
   blocks; server.js mounts apiErrorHandler as the last middleware so errors
   passed to next(err) follow the same rules.
   ─────────────────────────────────────────────────────────────────── */

import multer from 'multer';

/* Errors that mean "the database was not reachable right now", so the client
   should retry instead of treating the request as broken. */
export const TRANSIENT_DB_CODES = new Set([
    /* PostgreSQL SQLSTATE: connection_exception class, server shutdown or
       restart, and too_many_connections. */
    '08000', '08001', '08003', '08004', '08006',
    '57P01', '57P02', '57P03',
    '53300',
    /* Node socket errors raised by the pg and mssql drivers. */
    'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH',
    'EHOSTUNREACH', 'EAI_AGAIN', 'ENOTFOUND',
    /* mssql (tedious) connection-level failures. */
    'ESOCKET', 'ECONNCLOSED',
]);

export const TRANSIENT_MESSAGE = 'Database temporarily unreachable — please retry in a moment.';
export const INTERNAL_MESSAGE = 'Internal server error.';

const asObject = (err) => (err !== null && typeof err === 'object' ? err : {});

const httpStatusOf = (err) => {
    const e = asObject(err);
    const status = Number(e.status ?? e.statusCode);
    return Number.isInteger(status) ? status : null;
};

/** The deliberate 4xx status on an error, or null. */
export const clientErrorStatus = (err) => {
    const status = httpStatusOf(err);
    return status !== null && status >= 400 && status <= 499 ? status : null;
};

export const isTransientDbError = (err) => {
    const code = asObject(err).code;
    return code !== undefined && code !== null && TRANSIENT_DB_CODES.has(String(code));
};

/** The status sendError answers with for this error. */
export const errorStatus = (err) => {
    const clientStatus = clientErrorStatus(err);
    if (clientStatus !== null) return clientStatus;
    if (isTransientDbError(err)) return 503;
    const status = httpStatusOf(err);
    /* An explicit 5xx (e.g. 502 from an upstream call) keeps its status;
       its message is still replaced by the fallback. */
    return status !== null && status >= 500 && status <= 599 ? status : 500;
};

/* V8 stacks are `Name: message` followed by `    at fn (file:line:col)`.
   Skip the lines the message occupies (a message can span lines and hold
   SQL), then keep the first real frame so an unexpected TypeError is still
   traceable without logging any error text. */
const FRAME_RE = /^\s*at\s.*:\d+:\d+\)?\s*$/;
const originFrame = (err) => {
    const e = asObject(err);
    if (typeof e.stack !== 'string') return null;
    const messageLines = String(e.message ?? '').split('\n').length;
    const frame = e.stack.split('\n').slice(messageLines).find((line) => FRAME_RE.test(line));
    return frame ? frame.trim() : null;
};

const safeCode = (err) => {
    const code = asObject(err).code;
    return (typeof code === 'string' || typeof code === 'number') && String(code) !== ''
        ? String(code)
        : null;
};

/** Log an internal failure as tag + code (+ origin frame). Never the message, detail or SQL. */
export const logInternalError = (logTag, err, { level = 'error' } = {}) => {
    const frame = originFrame(err);
    const args = [logTag || '[api]', safeCode(err) || 'internal', ...(frame ? [frame] : [])];
    if (level === 'warn') console.warn(...args);
    else console.error(...args);
};

/**
 * Reply to a failed request without exposing internal error text.
 *
 * @param {import('express').Response} res
 * @param {unknown} err       anything that was thrown
 * @param {string}  fallback  user-facing copy for 5xx replies
 * @param {string}  logTag    server-log prefix, e.g. 'ledger getLedger error:'
 */
export const sendError = (res, err, fallback = INTERNAL_MESSAGE, logTag = '[api]') => {
    const e = asObject(err);
    const status = errorStatus(err);
    const code = safeCode(err);
    let body;

    if (status >= 400 && status <= 499) {
        body = {
            message: (typeof e.message === 'string' && e.message.trim()) ? e.message : fallback,
            ...(code ? { code } : {}),
        };
    } else if (status === 503 && isTransientDbError(err)) {
        logInternalError(logTag, err, { level: 'warn' });
        body = { message: TRANSIENT_MESSAGE, code };
    } else {
        logInternalError(logTag, err);
        body = { message: fallback || INTERNAL_MESSAGE };
    }

    /* Part of a file or stream already went out: the status can no longer
       change, so cut the connection rather than let a truncated download
       look complete. */
    if (res.headersSent) {
        if (typeof res.destroy === 'function') res.destroy();
        else if (typeof res.end === 'function') res.end();
        return res;
    }
    return res.status(status).json(body);
};

const MULTER_LIMIT_MESSAGES = {
    LIMIT_FILE_SIZE: 'One image is larger than the 20 MB limit.',
    LIMIT_FILE_COUNT: 'Too many files in one batch. Try fewer images at a time.',
    LIMIT_UNEXPECTED_FILE: 'Too many files in one batch. Try fewer images at a time.',
    LIMIT_PART_COUNT: 'Upload batch is too large. Try fewer images at a time.',
    LIMIT_FIELD_VALUE: 'Upload batch is too large. Try fewer images at a time.',
};

/* Express error middleware (4-arity) mounted last in server.js. Upload
   limits keep their specific copy; everything else follows sendError, so an
   error passed to next(err) shows its message only when it is a 4xx. */
export const apiErrorHandler = (err, _req, res, _next) => {
    const code = asObject(err).code;
    if (err instanceof multer.MulterError) {
        const status = typeof code === 'string' && code.startsWith('LIMIT_') ? 413 : 422;
        return res.status(status).json({
            message: MULTER_LIMIT_MESSAGES[code] || 'Upload could not be processed. Check the selected files and try again.',
            code,
        });
    }
    if (asObject(err).type === 'entity.too.large' || httpStatusOf(err) === 413) {
        return res.status(413).json({
            message: 'Upload is too large. Try fewer files at a time.',
            code: safeCode(err) || 'PAYLOAD_TOO_LARGE',
        });
    }
    return sendError(res, err, INTERNAL_MESSAGE, '[server] request failed:');
};
