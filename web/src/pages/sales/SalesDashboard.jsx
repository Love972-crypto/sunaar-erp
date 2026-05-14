import { IconReports } from '../../components/ui/Icons.jsx';

export const SalesDashboard = () => (
    <div className="page">
        <section className="greet rise d1">
            <div className="label"><IconReports size={11}/> &nbsp;Sales - Dashboard</div>
            <h1 className="name">Sales Overview</h1>
            <p className="tag">Company-wide sales insights — RSO, branch, product mix, monthly trend.</p>
        </section>

        <section className="rise d2 panel" style={{ marginBottom: 18 }}>
            <div className="panel-head">
                <h3>Coming soon</h3>
                <p>
                    Sales data layer is ready (93,077+ tag-level records, Jan-2022 → today).
                    CEO dashboard with RSO performance, branch comparison, top selling
                    products and aging analytics will be added here in the next phase.
                </p>
            </div>
        </section>
    </div>
);

export default SalesDashboard;
