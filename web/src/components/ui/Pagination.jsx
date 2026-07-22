import { AppPagination } from '../shared/AppPagination.jsx';

/**
 * Backward-compatible adapter for the legacy DataTable contract.
 * New code should import AppPagination directly.
 */
export const Pagination = ({
    page = 1,
    pages = 1,
    total = 0,
    onPage,
    loading = false,
    busy = false,
    ...props
}) => (
    <AppPagination
        {...props}
        page={page}
        pageCount={pages}
        totalRecords={total}
        onChange={onPage}
        loading={loading || busy}
    />
);

export default Pagination;
