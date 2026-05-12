import { useEffect, useMemo, useState } from 'react';
import { IconChevR } from './Icons.jsx';

const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
const clamp = (n, min, max) => Math.min(Math.max(n, min), max);

const Arrow = ({ dir }) => {
    const rotation = dir === 'left' ? 180 : 0;
    return <IconChevR size={14} style={{ transform: `rotate(${rotation}deg)` }} />;
};

const EdgeIcon = ({ dir }) => (
    <span className={`pg-edge-icon is-${dir}`} aria-hidden>
        <Arrow dir={dir} />
        <Arrow dir={dir} />
    </span>
);

export const Pagination = ({ page = 1, pages = 1, total = 0, perPage = 20, onPage }) => {
    const safePages = Math.max(1, Math.trunc(Number(pages) || 1));
    const safeTotal = Math.max(0, Math.trunc(Number(total) || 0));
    const safePerPage = Math.max(1, Math.trunc(Number(perPage) || 20));
    const current = clamp(Math.trunc(Number(page) || 1), 1, safePages);

    const [draft, setDraft] = useState(String(current));

    useEffect(() => {
        setDraft(String(current));
    }, [current]);

    const range = useMemo(() => {
        if (!safeTotal) return { start: 0, end: 0 };
        return {
            start: (current - 1) * safePerPage + 1,
            end: Math.min(current * safePerPage, safeTotal),
        };
    }, [current, safePerPage, safeTotal]);

    const go = (next) => {
        const target = clamp(Math.trunc(Number(next) || 1), 1, safePages);
        if (target !== current) onPage?.(target);
        else setDraft(String(target));
    };

    const submit = (e) => {
        e.preventDefault();
        go(draft);
    };

    const disabled = !safeTotal || safePages <= 1;

    return (
        <div className="pager">
            <span className="pager-meta">
                {safeTotal
                    ? <>Showing <b>{fmt(range.start)}</b>-<b>{fmt(range.end)}</b> of <b>{fmt(safeTotal)}</b></>
                    : 'No records'}
            </span>

            <form className="pager-controls" onSubmit={submit}>
                <button type="button" className="pg-btn pg-edge" disabled={current <= 1 || disabled}
                        onClick={() => go(1)} aria-label="First page">
                    <EdgeIcon dir="left" />
                </button>
                <button type="button" className="pg-btn" disabled={current <= 1 || disabled}
                        onClick={() => go(current - 1)} aria-label="Previous page">
                    <Arrow dir="left" />
                </button>

                <label className="pg-page-jump">
                    <input
                        className="pg-page-input"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        value={draft}
                        disabled={!safeTotal}
                        onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, '').slice(0, 15))}
                        onBlur={() => setDraft(String(current))}
                        aria-label="Page number"
                    />
                    <span className="pg-total">/ {fmt(safePages)}</span>
                </label>

                <button type="button" className="pg-btn" disabled={current >= safePages || disabled}
                        onClick={() => go(current + 1)} aria-label="Next page">
                    <Arrow dir="right" />
                </button>
                <button type="button" className="pg-btn pg-edge" disabled={current >= safePages || disabled}
                        onClick={() => go(safePages)} aria-label="Last page">
                    <EdgeIcon dir="right" />
                </button>
            </form>
        </div>
    );
};

export default Pagination;
