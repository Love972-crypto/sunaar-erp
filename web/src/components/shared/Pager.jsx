import './section-card.css';

/* Pager — THE compact pagination strip (Prev · x / y · Next).
 * Used in SectionCard headers and under tables. */
export const Pager = ({ page, pages, onPage, busy }) => {
    if (!pages || pages <= 1) return null;
    return (
        <div className="sov-pager" role="navigation" aria-label="Pagination">
            <button type="button" className="sov-pager__btn" disabled={busy || page <= 1} onClick={() => onPage(page - 1)}>Prev</button>
            <span className="sov-pager__info">{page} / {pages}</span>
            <button type="button" className="sov-pager__btn" disabled={busy || page >= pages} onClick={() => onPage(page + 1)}>Next</button>
        </div>
    );
};

export default Pager;
