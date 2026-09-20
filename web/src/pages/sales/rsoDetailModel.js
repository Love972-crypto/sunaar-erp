export const RSO_TREND_COLUMNS = [
    /* Text columns (SEC-19): the RSO carries its employee code, and the
       showroom list is codes; a spreadsheet must keep both as written. */
    { key: 'rso', label: 'RSO', text: true }, { key: 'selectedShowrooms', label: 'Selected showrooms', text: true },
    { key: 'selectedFrom', label: 'Selected from' }, { key: 'selectedTo', label: 'Selected to' },
    { key: 'contextFrom', label: 'Context from' }, { key: 'contextTo', label: 'Context to' },
    { key: 'month', label: 'Month' }, { key: 'coverage', label: 'Observed records' },
    { key: 'bills', label: 'Distinct bills (FY / showroom / invoice)' },
    { key: 'sourceLines', label: 'Source lines including returns' }, { key: 'value', label: 'Sales value INR' },
    { key: 'gold', label: 'Gold plain INR' }, { key: 'diamond', label: 'Diamond INR' },
    { key: 'pjws', label: 'PJWS INR' }, { key: 'others', label: 'Others INR' },
    { key: 'completeness', label: 'Synchronization completeness' },
    { key:'category',label:'Selected category' },
];

/** The SEC-19 preamble of a 13-month trend CSV (U141). `subject` names the
 *  RSO or showroom; toReportCsv adds the row count. */
export function rsoTrendExportMeta(report, filters, { subject, kind = 'RSO' } = {}) {
    const showrooms = (report?.branches || []).map(branch => branch.code).filter(Boolean).sort();
    return {
        report: `${kind} 13-month sales trend · ${subject || 'Not named'}`,
        scope: kind === 'Showroom' ? 'This showroom, within your access' : 'This RSO, within your access',
        filters: [
            ['From', filters.from], ['To', filters.to],
            ['Showrooms', showrooms.length ? showrooms.join(', ') : 'All authorized showrooms'],
            ['Category', report?.metadata?.category || filters.cat || 'All categories'],
        ],
        dateBasis: `Source sale date (IST); 13-month context ${report?.trendRange?.from || 'not reported'} to ${report?.trendRange?.to || 'not reported'}`,
        coverage: `Synchronization completeness: ${report?.metadata?.completeness || 'unverified'}. A month with no observed records is marked No data and its figures are blank, never 0.`,
    };
}

export function rsoTrendExportRows(report, filters) {
    const category = (row, slug) => row.byCategory?.find(item => item.slug === slug)?.value ?? null;
    return (report.trend || []).map(row => ({
        rso: report.emp_code ? `${report.emp_code} ${report.name}` : report.name,
        selectedShowrooms: (report.branches || []).map(branch => branch.code).sort().join(', '),
        selectedFrom: filters.from, selectedTo: filters.to,
        contextFrom: report.trendRange?.from, contextTo: report.trendRange?.to,
        month: row.month, coverage: row.coverage ? 'Observed' : 'No data',
        sourceLines: row.sourceLines, bills: row.bills, value: row.value,
        gold: category(row, 'gold-plain'), diamond: category(row, 'diamond-jewellery'),
        pjws: category(row, 'pjws'), others: category(row, 'others'),
        completeness: report.metadata?.completeness || 'unverified',
        category: report.metadata?.category || filters.cat || 'All categories',
    }));
}
