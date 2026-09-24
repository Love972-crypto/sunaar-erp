import { useEffect, useId, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { stockApi } from '../../api/stock.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { principalKey } from '../../utils/principalKey.js';
import { stockToday, stockCoverageText } from '../../utils/stockReporting.js';
import { saveWorkbook, readBlobError } from '../../utils/workbookDownload.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { FormDrawer } from '../ui/FormDrawer.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { TextField } from '../../anvatrix/Fields.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { IconDownload, IconRotate } from '../ui/Icons.jsx';
import { drillFilters, drillRowId, drillNumber, drillNumberTitle, drillValue,
decodeDrillResponse } from './stockDrilldownModel.js';

const StockDrillContent = ({ actor, cat, date, filters, unit, allowExport, searchRef }) => {
  const session = useId();
  const [query, setQuery] = useState(''),[appliedQuery, setAppliedQuery] = useState(''),[page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const mounted = useRef(false),activity = useRef(0),exportController = useRef(null);
  const key = useMemo(() => ['stock', 'drill-rows', actor, session, cat, date, filters, appliedQuery, page],
  [actor, session, cat, date, filters, appliedQuery, page]);
  const result = useApiQuery(key, async ({ signal }) => decodeDrillResponse(
    await stockApi.byCategory(cat, { date, ...filters, q: appliedQuery, page, perPage: PAGINATION_PAGE_SIZE }, { signal }), { cat, date, page }),
  { gcTime: 0, staleTime: 0 });
  const data = result.data,owner = queryClient.getQueryCache().find({ queryKey: key, exact: true });
  const view = useRef(null);
  view.current = JSON.stringify([key, query, data?.sourceVersion, allowExport]);
  const cancelExport = () => {activity.current += 1;exportController.current?.abort();exportController.current = null;setExporting(false);};
  useEffect(() => {mounted.current = true;return () => {mounted.current = false;activity.current += 1;exportController.current?.abort();};}, []);
  useEffect(() => {const timer = setTimeout(() => setAppliedQuery(query.trim()), 250);return () => clearTimeout(timer);}, [query]);
  useEffect(() => {
    if (data && page > data.pagination.pages) {cancelExport();setPage(data.pagination.pages);}
  }, [data, page]);
  const search = (value) => {cancelExport();setQuery(value);setPage(1);if (!value.trim()) setAppliedQuery('');};
  const changePage = (next) => {cancelExport();setPage(next);};
  const reload = () => {cancelExport();return result.refetch();};
  const pendingSearch = query.trim() !== appliedQuery;

  /* One server workbook (requireExport('stock')) with every tag of this
     selection: the panel's filters and applied search, every source field
     and the source coverage, read in one snapshot on the server. */
  const exportRows = async () => {
    if (!allowExport || !data || pendingSearch || exportController.current || !owner) return;
    if (data.total === 0) {toast.error('Nothing to export for this selection.');return;}
    const controller = new AbortController(),generation = activity.current,snapshot = view.current;
    exportController.current = controller;setExporting(true);
    const current = () => mounted.current && !controller.signal.aborted && activity.current === generation &&
    view.current === snapshot && queryClient.getQueryCache().find({ queryKey: key, exact: true }) === owner;
    try {
      const response = await stockApi.byCategoryExportXlsx(cat, { date, ...filters, q: appliedQuery }, { signal: controller.signal });
      if (!current()) return;
      saveWorkbook(response, `stock-tags-${cat}-${date}.xlsx`);
      toast.success('Excel report downloaded.');
    } catch (error) {
      if (current()) toast.error(getApiErrorMessage(await readBlobError(error), 'Stock export was not completed. Reload and try again.'));
    } finally {
      if (exportController.current === controller) {exportController.current = null;if (mounted.current) setExporting(false);}
    }
  };

  const rawColumns = data?.columns || [];
  const sourceValue = (row, column) => <span title={row[column] == null ? 'Not available' : String(row[column])}>{drillValue(row[column], column)}</span>;
  const rows = data?.rows || [];
  const items = rows.map((row) => ({
    id: drillRowId(row),
    title: row._tag_id,
    meta: `${row._branch_code_now || row._branch_code || '—'} · ${row._branch_name_now || '—'}`,
    facts: [
    { k: 'Tag', v: row._tag_id },
    { k: 'Branch', v: row._branch_code_now },
    { k: 'Showroom', v: row._branch_name_now },
    ...rawColumns.map((column) => ({ k: column, v: sourceValue(row, column) }))],

    detail:
    <dl className="stock-drill-fields">
                {rawColumns.map((column) =>
      <div key={column}><dt>{column}</dt><dd>{sourceValue(row, column)}</dd></div>
      )}
            </dl>

  }));
  const metrics = data?.metrics,weight = unit === 'ct' ? metrics?.carat : metrics?.netWeight;
  return <div className="stock-drill-content">
        <div className="stock-drill-summary" aria-label="Selection totals">
            <span title={drillNumberTitle(metrics?.pieces, 'tags')}><em>Observed tags</em><strong>{drillNumber(metrics?.pieces, 0)}</strong></span>
            <span title={drillNumberTitle(weight, unit)}><em>{unit === 'ct' ? 'Carat' : 'Net weight'}</em><strong>{weight == null || weight === '' ? 'Not available' : `${drillNumber(weight)} ${unit}`}</strong></span>
            <span title={metrics?.stockValue == null ? 'Not available' : `₹${drillNumberTitle(metrics.stockValue)}`}><em>Stock value</em><strong>{metrics?.stockValue == null ? 'Not available' : `₹${drillNumber(metrics.stockValue)}`}</strong></span>
        </div>
        {data && <p className="stock-drill-source" role="status">{stockCoverageText(data.coverage)} Values are observed stock for {date}; unavailable source fields remain blank.</p>}
        {result.backgroundError && <p className="stock-drill-source" role="alert">Refresh failed. The previous selection remains visible. {result.backgroundError}</p>}
        <div className="stock-drill-read-controls">
            <TextField inputRef={searchRef} value={query} onChange={search} maxLength={120} placeholder="Tag, branch, product..."
      type="search" aria-label="Search tags" />
            <div className="stock-drill-read-actions">
                <Button label="Reload" variant="secondary" loading={result.isFetching} onClick={reload} icon={<IconRotate size={14} />} />
                {allowExport && <Button label="Download Excel" variant="secondary" loading={exporting}
        disabled={!data || pendingSearch || result.isFetching} onClick={exportRows} icon={<IconDownload size={14} />} />}
            </div>
        </div>
        {pendingSearch && <p className="stock-drill-source" role="status">Updating the tag search…</p>}
        {!data && !result.error ? <SkeletonRows count={5} /> : null}
        {result.error && !rows.length ?
    <Banner
      tone="danger"
      title="Stock tags could not load"
      body={typeof result.error === 'string' ? result.error : undefined}
      action={<Button label="Try again" variant="ghost" onClick={reload} />} /> :

    null}
        {data && !rows.length && !result.error ?
    <EmptyState
      title="No matching tags"
      body="This search has no observed rows. Review source coverage before interpreting an empty result as zero stock." /> :

    null}
        {rows.length ?
    <>
                <RecordList items={items} empty="No matching tags" />
                <Pager
        page={page}
        pages={data?.pagination.pages ?? 0}
        records={data?.total ?? 0}
        onGo={changePage} />
      
            </> :
    null}
    </div>;
};

export const StockDrilldownModal = ({ open, onClose, cat, date, title = 'Stock details', subtitle, filters = {}, unit = 'g', allowExport = false }) => {
  const { user } = useAuth(),searchRef = useRef(null);
  const actor = principalKey(user),selectedDate = date || stockToday(),filterSignature = JSON.stringify(drillFilters(filters));
  const normalizedFilters = useMemo(() => JSON.parse(filterSignature), [filterSignature]);
  const context = JSON.stringify([actor, cat, selectedDate, normalizedFilters, unit, allowExport]);
  return <FormDrawer open={open} onClose={onClose} title={title} sub={subtitle} initialFocusRef={searchRef}
  className="stock-drill-drawer" footer={<Button label="Close details" variant="secondary" onClick={onClose} />}>
        {open && <StockDrillContent key={context} actor={actor} cat={cat} date={selectedDate} filters={normalizedFilters}
    unit={unit} allowExport={allowExport} searchRef={searchRef} />}
    </FormDrawer>;
};

export default StockDrilldownModal;