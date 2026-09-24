import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';

import { NormOrderDrawer } from '../../components/stock/NormOrderDrawer.jsx';
import { VendorCartDrawer } from '../../components/vendor/VendorCartDrawer.jsx';
import { SelectField } from '../../anvatrix/Fields.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { Surface, PageHeader } from '../../anvatrix/Chrome.jsx';
import {
    NormCoverageSection, NORM_COVERAGE_CATEGORIES, NORM_COVERAGE_CATEGORY_OPTIONS,
} from './components/NormCoverageSection.jsx';

export const StockNormCoverage = () => {
    const { main } = useParams();
    const meta = NORM_COVERAGE_CATEGORIES[main];
    const { user } = useAuth();
    const navigate = useNavigate();
    const [orderSelection, setOrderSelection] = useState(null);
    const [orderCartBranch, setOrderCartBranch] = useState(null);

    if (!meta) return <Navigate to="/stock/norm-coverage/gold-plain" replace />;

    const categoryFilter = (
        <SelectField
            label="Category"
            value={main}
            options={NORM_COVERAGE_CATEGORY_OPTIONS}
            onChange={(value) => { if (value && value !== main) navigate(`/stock/norm-coverage/${value}`); }}
        />
    );

    return (
        <Surface className="norm-coverage-page">
            <PageHeader title={`Norm coverage · ${meta?.label || 'Gold plain'}`} subtitle="What can be ordered from coverage" />
            <NormCoverageSection
                main={main}
                meta={meta}
                user={user}
                onOrder={setOrderSelection}
                categoryFilter={categoryFilter}
            />
            {orderSelection && (
                <NormOrderDrawer
                    key={`${orderSelection.branch.id}:${orderSelection.slab.id}`}
                    selection={orderSelection}
                    onClose={() => setOrderSelection(null)}
                    onOpenCart={(branchId) => { setOrderSelection(null); setOrderCartBranch(branchId); }}
                />
            )}
            <VendorCartDrawer
                open={orderCartBranch !== null}
                initialBranchId={orderCartBranch}
                onClose={() => setOrderCartBranch(null)}
            />
        </Surface>
    );
};

export default StockNormCoverage;
