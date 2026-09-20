import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';

import { NormOrderDrawer } from '../../components/stock/NormOrderDrawer.jsx';
import { VendorCartDrawer } from '../../components/vendor/VendorCartDrawer.jsx';
import { AppDropdown } from '../../components/shared/index.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import {
    NormCoverageSection, NORM_COVERAGE_CATEGORIES, NORM_COVERAGE_CATEGORY_OPTIONS,
} from './components/NormCoverageSection.jsx';
import '../../styles/stock-pages.css';

/* Norm coverage · <category> (design D-Norm-coverage-to-order-t-1): its own
   screen under Stock, so a buyer reaches what can be ordered without
   scrolling past the product norm editor. The route guard in App.jsx uses the
   same roles as NORM_COVERAGE_ROLES. The Category filter changes the route;
   the order drawer and the cart mount here exactly as on the norms page. */
export const StockNormCoverage = () => {
    const { main } = useParams();
    const meta = NORM_COVERAGE_CATEGORIES[main];
    const { user } = useAuth();
    const navigate = useNavigate();
    const [orderSelection, setOrderSelection] = useState(null);
    const [orderCartBranch, setOrderCartBranch] = useState(null);

    usePageHeaderSet({
        label: 'Stock',
        title: `Norm coverage · ${meta?.label || 'Gold plain'}`,
    });

    if (!meta) return <Navigate to="/stock/norm-coverage/gold-plain" replace />;

    const categoryFilter = (
        <AppDropdown label="Category" value={main} options={NORM_COVERAGE_CATEGORY_OPTIONS}
            onChange={(value) => { if (value && value !== main) navigate(`/stock/norm-coverage/${value}`); }}
            allowClear={false} searchable={false} />
    );

    return (
        <div className="page stx stock-norm-coverage-page">
            <NormCoverageSection main={main} meta={meta} user={user} onOrder={setOrderSelection}
                categoryFilter={categoryFilter} />

            {orderSelection && <NormOrderDrawer key={`${orderSelection.branch.id}:${orderSelection.slab.id}`}
                selection={orderSelection} onClose={() => setOrderSelection(null)}
                onOpenCart={(branchId) => { setOrderSelection(null); setOrderCartBranch(branchId); }} />}
            <VendorCartDrawer open={orderCartBranch !== null} initialBranchId={orderCartBranch}
                onClose={() => setOrderCartBranch(null)} />
        </div>
    );
};

export default StockNormCoverage;
