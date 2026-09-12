import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { PAGINATION_PAGE_SIZE } from '../constants/pagination.js';

/* Catalogue grids fill complete rows. Operational tables retain their
 * canonical 15-record pages; only grid list requests opt into this size. */
export const useCatalogueGridPagination = (onPageChange) => {
    const [grid, setGrid] = useState(null);
    const [perPage, setPerPage] = useState(PAGINATION_PAGE_SIZE);
    const currentSize = useRef(PAGINATION_PAGE_SIZE);
    const gridRef = useCallback((element) => setGrid(element), []);

    useLayoutEffect(() => {
        if (!grid) return undefined;
        const measure = () => {
            const tracks = getComputedStyle(grid).gridTemplateColumns;
            const columns = Math.max(1, tracks.split(/\s+/).filter((track) => Number.parseFloat(track) > 0).length);
            const next = Math.min(30, Math.ceil(PAGINATION_PAGE_SIZE / columns) * columns);
            if (next !== currentSize.current) {
                currentSize.current = next;
                onPageChange(1);
                setPerPage(next);
            }
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(grid);
        return () => observer.disconnect();
    }, [grid, onPageChange]);

    return { gridRef, perPage };
};
