import { useParams, Navigate } from 'react-router-dom';

/* Single component handles all 7 sub-routes. URL slug → human label.
   Pages are placeholders for now; data view + drill will come once
   the payments data pipeline lands in the backend. */
const VIEW_META = {
    'dashboard':       { label: 'Payments Dashboard',      desc: 'Collection KPIs across modes, branches, RSOs.' },
    'gep':             { label: 'GEP Collections',         desc: 'Gold-exchange-program payments.' },
    'sls':             { label: 'SLS Collections',         desc: 'Sales-linked-savings collections.' },
    'advance':         { label: 'Advance Collections',     desc: 'Advance bookings & partial payments.' },
    'booking':         { label: 'Booking Collections',     desc: 'Order-booking payments.' },
    'customer-order':  { label: 'Customer Order Payments', desc: 'Payments tied to customer special orders.' },
    'others':          { label: 'Other Payments',          desc: 'Misc collections not in any other bucket.' },
};

export const PaymentMethodPage = () => {
    const { view } = useParams();
    if (!VIEW_META[view]) return <Navigate to="/payments/dashboard" replace />;
    const meta = VIEW_META[view];

    return (
        <div className="page payments-page">
            <section className="greet rise d1">
                <div className="label">Payments &mdash; {view.replace(/-/g, ' ').toUpperCase()}</div>
                <h1 className="name">{meta.label}</h1>
                <p className="tag">{meta.desc}</p>
            </section>

            <section className="panel rise d2" style={{ padding: '32px 28px', textAlign: 'center' }}>
                <h3 style={{ margin: 0, fontSize: 16, letterSpacing: '0.06em' }}>
                    Coming soon
                </h3>
                <p style={{ margin: '10px auto 0', maxWidth: 560, color: 'var(--text-muted)', fontSize: 13, lineHeight: 1.5 }}>
                    Data pipeline (payments &mdash; like sales) is being set up.
                    Once the cron starts populating <code>payments.collections</code> from <code>sp_PaymentWiseCollection</code>,
                    this page will show {meta.label.toLowerCase()} with filters, totals, and drill-downs.
                </p>
            </section>
        </div>
    );
};

export default PaymentMethodPage;
