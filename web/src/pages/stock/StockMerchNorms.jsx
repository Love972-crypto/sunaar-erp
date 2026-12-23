import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Surface, PageHeader } from '../../anvatrix/Chrome.jsx';
import { api } from '../../api/client.js';
import merchBuild from './merchBuild.json';

/* Stock → Merch Norms. The route is behind the ERP sign-in and role check (App.jsx
   ProtectedRoute: no sign-in → /login, which comes back here). Once the API also accepts the
   sign-in, the merch site opens full screen: web/public/merch (tools/merch-norms/export-erp.mjs),
   with every figure from /api/stock/merch. That page sends anyone without a sign-in back here.
   ?date=YYYY-MM-DD is passed on: the stock date, and the end of the Sale / Turn year. */
export default function StockMerchNorms() {
    const { search } = useLocation();
    const [error, setError] = useState('');

    useEffect(() => {
        const ctrl = new AbortController();
        const date = new URLSearchParams(search).get('date');
        const target = `${merchBuild.page}${date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? `&date=${date}` : ''}`;
        /* A bad or stale sign-in gets a 401 here, which signs the user out to /login (api client). */
        api.get('/stock/merch/dates', { signal: ctrl.signal })
            .then(() => window.location.replace(target))
            .catch((e) => {
                if (ctrl.signal.aborted) return;
                setError(e?.response?.status === 403
                    ? 'Merch Norms are for super admin, admin and inventory.'
                    : 'Merch Norms could not open. Please try again.');
            });
        return () => ctrl.abort();
    }, [search]);

    return (
        <Surface className="merch-norms-page">
            <PageHeader title="Merch Norms" subtitle={error || 'Opening…'} />
        </Surface>
    );
}
