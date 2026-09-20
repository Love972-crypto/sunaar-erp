// Log the registered route template after Express has matched it. Raw URLs,
// query strings and Referer headers can contain customer identifiers, search
// text, password-reset tokens and EventSource bearer credentials.
export function safeAccessRoute(req) {
    const template = req.route?.path;
    if (typeof template !== 'string') return req.route ? '[pattern route]' : '[unmatched route]';
    return template.replace(/[\r\n\t]/g, ' ');
}

export const accessLogFormat = ':method :safe-route :status :res[content-length] - :response-time ms';
