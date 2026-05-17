import { Pagination } from '../ui/Pagination.jsx';

export const AppPagination = ({
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    onPageChange,
    onPageSizeChange,
    pageSizeOptions,
    ...rest
}) => (
    <Pagination
        page={currentPage}
        pages={totalPages}
        total={totalItems}
        perPage={pageSize}
        onPage={onPageChange}
        onPerPage={onPageSizeChange}
        pageSizeOptions={pageSizeOptions}
        {...rest}
    />
);

export default AppPagination;
