import { createContext, useCallback, useContext, useEffect, useState } from 'react';

/* ─── PageHeaderContext ──────────────────────────────────────────────
 *
 * Lets any page declaratively register the metadata that should appear
 * in the topbar (section label, page title, tagline). The AppShell
 * reads this and renders it, so the body of each page no longer needs
 * its own <section className="greet"> block — the main content area
 * gets that vertical space back.
 *
 * Usage from a page:
 *
 *   import { usePageHeaderSet } from '../context/PageHeaderContext.jsx';
 *   ...
 *   usePageHeaderSet({
 *       label: 'Organisation',
 *       title: 'Branches',
 *       tag: 'Add, edit, search and bulk-upload your showrooms.',
 *   });
 *
 * The header is cleared automatically on unmount.
 * ──────────────────────────────────────────────────────────────────── */

const PageHeaderContext = createContext({
    label: '',
    title: '',
    tag: '',
    setHeader: () => {},
});

export const PageHeaderProvider = ({ children }) => {
    const [header, setHeader] = useState({ label: '', title: '', tag: '' });

    /* Merge updates so a page can update one field without erasing
     * others (rare, but useful for live-changing titles). */
    const updateHeader = useCallback((next) => {
        setHeader((prev) => ({ ...prev, ...next }));
    }, []);

    return (
        <PageHeaderContext.Provider value={{ ...header, setHeader: updateHeader }}>
            {children}
        </PageHeaderContext.Provider>
    );
};

export const usePageHeader = () => useContext(PageHeaderContext);

/* Convenience hook for pages — set on mount, clear on unmount. */
export const usePageHeaderSet = ({ label = '', title = '', tag = '' }) => {
    const { setHeader } = usePageHeader();
    useEffect(() => {
        setHeader({ label, title, tag });
        return () => setHeader({ label: '', title: '', tag: '' });
    }, [label, title, tag, setHeader]);
};

export default PageHeaderContext;
