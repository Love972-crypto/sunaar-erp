import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { businessToday, readReportingFilters, reportingFilterError, reportingRange, writeReportingFilters } from '../utils/salesReporting.js';

// URL state is the applied scope. Draft editing stays in the shared toolbar;
// browser Back and drill-down return restore the exact committed selection.
export const useSalesReportingFilters = () => {
    const [params, setParams] = useSearchParams();
    const today = businessToday();
    const query = params.toString();
    const filters = useMemo(() => readReportingFilters(new URLSearchParams(query), today), [query, today]);
    const error = reportingFilterError(filters, today);
    const apply = useCallback(next => {
        if (reportingFilterError(next)) return false;
        setParams(previous => writeReportingFilters(previous, next));
        return true;
    }, [setParams]);
    const reset = useCallback(() => apply({ ...reportingRange(), branchCodes: [] }), [apply]);
    return { filters, apply, reset, error, today };
};
