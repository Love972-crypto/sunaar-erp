/* Once-per-day "advance orders pending" popup for vendors. Fires on app load
   (a fresh calendar day) if the vendor has orders to confirm/dispatch — the
   "har din vendor ko popup aaye" nudge. localStorage-gated so it shows at most
   once per day. Renders nothing. */
import { useEffect, useRef } from 'react';
import toast from 'react-hot-toast';
import { useNavigate } from 'react-router-dom';

import { advanceOrdersApi } from '../api/advanceOrders.js';
import { useAuth } from '../context/AuthContext.jsx';
import { AppButton } from '../components/shared/index.js';
import { IconBox } from '../components/ui/Icons.jsx';

import '../styles/advance-orders.css';

const LS_KEY = 'sunaar.vendor.advReminder';
const today = () => new Date().toISOString().slice(0, 10);   // YYYY-MM-DD (browser date)

export const VendorAdvanceReminder = () => {
    const { user } = useAuth();
    const navigate = useNavigate();
    const firedRef = useRef(false);

    useEffect(() => {
        if (user?.role !== 'vendor' || firedRef.current) return;
        firedRef.current = true;
        if (localStorage.getItem(LS_KEY) === today()) return;   // already nudged today

        advanceOrdersApi.vendorCounts().then((c) => {
            const toConfirm = Number(c?.to_confirm) || 0;
            const toDispatch = Number(c?.to_dispatch) || 0;
            if (toConfirm + toDispatch === 0) return;
            localStorage.setItem(LS_KEY, today());

            const msg = (toConfirm > 0 && toDispatch > 0)
                ? `${toConfirm} to confirm · ${toDispatch} to dispatch`
                : toDispatch > 0
                    ? `${toDispatch} order${toDispatch === 1 ? '' : 's'} pending dispatch`
                    : `${toConfirm} new order${toConfirm === 1 ? '' : 's'} to confirm`;

            toast((t) => (
                <div className="aox-reminder">
                    <span className="aox-reminder__icon" aria-hidden="true">
                        <IconBox size={16} />
                    </span>
                    <span className="aox-reminder__copy">
                        <span>Advance Orders</span>
                        <strong>{msg}</strong>
                    </span>
                    <AppButton
                        variant="secondary"
                        size="sm"
                        onClick={() => { toast.dismiss(t.id); navigate('/vendor/advance-orders'); }}
                    >
                        Review orders
                    </AppButton>
                </div>
            ), { duration: 9000 });
        }).catch(() => { /* soft — no popup on error */ });
    }, [user, navigate]);

    return null;
};

export default VendorAdvanceReminder;
