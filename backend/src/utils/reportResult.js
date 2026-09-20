export const assertReportRecordset = result => {
    if (!Array.isArray(result?.recordset) || result.recordset.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
        throw Object.assign(new Error('The report source returned an invalid result.'), { code: 'INVALID_REPORT_RESULT' });
    }
    return result.recordset;
};
export const shapeReportResult = (result, extras = {}) => {
    assertReportRecordset(result);
    const columns = new Set(Object.keys(result.recordset.columns || {}));
    for (const row of result.recordset) for (const key of Object.keys(row)) columns.add(key);
    return {
        rowCount: result.recordset.length, columns: [...columns], rows: result.recordset,
        executionMs: result._ms ?? null, cached: result._cached === true,
        cacheAgeMs: result._cacheAgeMs ?? null, source: result._source ?? 'mssql',
        warning: result._warning ?? null,
        // Request parameters are not proof of the source's actual reporting window.
        requestedRange: result._requestedRange ?? null,
        requestedBoid: result._requestedBoid ?? null,
        readComplete: true,
        ...extras,
    };
};
