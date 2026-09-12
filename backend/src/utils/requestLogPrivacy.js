// One access-log exclusion owner. Customer read URLs contain identity keys or
// searches; media URLs carry bearer tickets and AI URLs can carry context.
// This matches Express's case-insensitive routes without matching sibling
// paths — `/api/crm/customer-mis-diagnostic` is a different route and must
// still be logged, so each stem is matched whole, never as a prefix.

/* The CRM route stems whose URLs carry a customer identity or a search term.
 *
 * This list is the single source of truth: crm.routes.js imports it for the
 * `Cache-Control: no-store` middleware, so a stem can never be protected in
 * one place and logged in the other. Add a new customer-facing stem here and
 * both concerns follow. */
export const SENSITIVE_CRM_STEMS = Object.freeze([
    'customer-mis',            // + /export
    'customer-overview',
    'customer-bills',
    'customer-bill-items',
    'customer-bill-payments',
    'customer',                // legacy profile read, key in the path
    'calling',                 // general calling queue, key in the path
]);

/* Mounts outside /api/crm whose URL carries a credential or an identity. */
const SENSITIVE_MOUNTS = Object.freeze([
    'training/media',          // bearer ticket in the URL
    'ai',                      // prompt context in the query
    'customer-references',     // /check-mobile?mobile=<number>
    /* EventSource cannot set an Authorization header, so the SSE stream
       authenticates with ?token=<JWT> in the URL. That is unavoidable here,
       but writing a live bearer token into the access log is not: anyone who
       can read the log could sign in as that user until the token expires. */
    'events',
]);

const group = (values) => values.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
// A stem matches only when the URL ends there or continues with / or ? — so a
// longer, unrelated route name is never swept into the exclusion by accident.
const SENSITIVE_API_PATH = new RegExp(
    `^/api/(?:(?:${group(SENSITIVE_MOUNTS)})|crm/(?:${group(SENSITIVE_CRM_STEMS)}))(?:/|\\?|$)`,
    'i',
);

export const skipSensitiveRequestLog = (req) => SENSITIVE_API_PATH.test(String(req.originalUrl || req.url || ''));
