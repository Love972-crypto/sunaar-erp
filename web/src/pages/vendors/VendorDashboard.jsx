import { useMemo } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';

/**
 * Vendor home — first screen a vendor sees after logging in.
 * Phase 2: placeholder with status overview only. Add-product, bulk upload,
 * orders received and order history pages land in Phase 3-6.
 */
export const VendorDashboard = () => {
    const { user } = useAuth();
    const firstName = useMemo(() => (user?.full_name || '').split(' ')[0] || 'Vendor', [user]);

    usePageHeaderSet({
        label: 'Vendor Portal',
        title: `Welcome, ${firstName}`,
        tag: 'Track your uploaded products, review orders from showrooms, and respond to manager requests.',
    });

    return (
        <div className="page">
            <div className="entity-list-wrap" style={{ paddingBlock: 24 }}>
                <div
                    style={{
                        display: 'grid',
                        gap: 'var(--space-3, 16px)',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    }}
                >
                    <DashCard
                        eyebrow="My products"
                        title="0"
                        sub="Uploaded so far"
                        hint="Add Product flow coming soon."
                    />
                    <DashCard
                        eyebrow="Pending review"
                        title="0"
                        sub="Awaiting manager"
                    />
                    <DashCard
                        eyebrow="Approved"
                        title="0"
                        sub="Available for orders"
                    />
                    <DashCard
                        eyebrow="Orders received"
                        title="0"
                        sub="From showrooms"
                    />
                </div>

                <div
                    className="entity-empty-state"
                    style={{ marginTop: 'var(--space-4, 24px)', padding: 24 }}
                >
                    <h2 style={{ fontSize: 18, marginBlockEnd: 8 }}>Your vendor portal is being set up</h2>
                    <p style={{ color: 'var(--text-muted, #6f6a63)', maxWidth: 560 }}>
                        The next phase wires up product uploads (single + bulk via Excel/ZIP),
                        manager review flow, cart, and order confirmation. Your account is
                        already verified — once those screens go live, you will see them in
                        the sidebar on the left.
                    </p>
                </div>
            </div>
        </div>
    );
};

const DashCard = ({ eyebrow, title, sub, hint }) => (
    <div
        className="ent-card"
        style={{
            padding: 'var(--space-3, 16px)',
            display: 'grid',
            gap: 4,
            minHeight: 124,
        }}
    >
        <div className="ent-card__eyebrow">{eyebrow}</div>
        <div style={{ fontSize: 28, lineHeight: 1.1 }}>{title}</div>
        <div style={{ color: 'var(--text-muted, #6f6a63)', fontSize: 13 }}>{sub}</div>
        {hint && (
            <div style={{ color: 'var(--text-muted, #6f6a63)', fontSize: 11, marginTop: 4 }}>{hint}</div>
        )}
    </div>
);

export default VendorDashboard;
