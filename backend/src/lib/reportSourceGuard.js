import { assertReportRecordset } from '../utils/reportResult.js';

/* Some HO procedures catch linked-server errors, PRINT the error and return
 * the other branches' rows normally. A resolved execute() is therefore not
 * enough to authorize replacement. Keep only fixed diagnostic labels: source
 * messages can contain credentials, addresses or dynamic SQL. */
const FAILURE_MESSAGES = [
    [/^[^a-z0-9]*failed\s*:/i, 'Source reported a failed branch read.'],
    [/\blogin\s+(?:timeout(?:\s+expired)?|failed|failure)\b/i, 'Source reported a login failure or timeout.'],
    [/\b(?:timeout\s+expired|timed\s+out)\b/i, 'Source reported a timeout.'],
    [/\bnetwork[-\s]related\b.*\berror\b|\bnetwork\s+(?:error|failure)\b|\bnetwork\s+interfaces\s*:\s*error\b/i,
        'Source reported a network failure.'],
    [/\berror\s+(?:while\s+)?executing\s+(?:the\s+)?dynamic\s+sql\b/i,
        'Source reported a dynamic SQL execution failure.'],
    [/\b(?:cannot|could\s+not|unable\s+to|failed\s+to)\s+(?:establish|open|initialize|initialise|connect|execute|fetch|retrieve)\b/i,
        'Source could not read a report dependency.'],
    [/\b(?:linked[-\s]server|ole\s+db\s+provider)\b.*\b(?:error|failed|failure|unavailable|unreachable)\b/i,
        'Source reported a linked-server failure.'],
];
const MAX_WARNINGS = 6;

const incompleteReport = (reason, message, result, warnings = []) => {
    const error = Object.assign(new Error(message), {
        code: 'SOURCE_REPORT_INCOMPLETE', reason, warnings,
    });
    /* An explicitly non-destructive recovery path may inspect observed rows.
     * They must never become an implicit successful replacement, nor leak
     * into JSON/log serialization of the error. */
    if (result !== undefined) Object.defineProperty(error, 'partialResult', { value: result });
    return error;
};

/** Execute an MSSQL report while observing source failure PRINT/info events.
 * Returns the original result. Empty-but-valid output remains the caller's
 * policy; malformed output and source failure messages never count as complete.
 * Ordinary progress PRINTs and SQL aggregate warnings are allowed. */
export const executeCompleteReport = async (request, procedure) => {
    if (typeof request?.on !== 'function' || typeof request?.removeListener !== 'function') {
        throw incompleteReport('unobservable-request', 'Source report failure messages could not be observed.');
    }
    const warnings = new Set();
    const onInfo = (info) => {
        const message = String(info?.message ?? info ?? '').replace(/\s+/g, ' ');
        const diagnostic = FAILURE_MESSAGES.find(([pattern]) => pattern.test(message))?.[1]
            || (Number(info?.class ?? info?.severity) >= 11 ? 'Source reported an execution error.' : null);
        if (diagnostic && warnings.size < MAX_WARNINGS) warnings.add(diagnostic);
    };
    request.on('info', onInfo);
    try {
        // Preserve the original rejection when execute itself fails.
        const result = await request.execute(procedure);
        if (warnings.size) {
            throw incompleteReport('source-warning',
                `Source report is incomplete. ${[...warnings].join(' ')}`.slice(0, 500), result, [...warnings]);
        }
        try { assertReportRecordset(result); }
        catch {
            throw incompleteReport('invalid-recordset', 'Source report returned an invalid result.', result);
        }
        return result;
    } finally {
        request.removeListener('info', onInfo);
    }
};
