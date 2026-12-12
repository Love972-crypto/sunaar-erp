import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';

import App from './App.jsx';
import { RouteErrorBoundary } from './components/RouteErrorBoundary.jsx';
import { useCompactView } from './components/shared/useCompactView.js';
import { AuthProvider } from './context/AuthContext.jsx';
import { CartProvider } from './context/CartContext.jsx';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './api/queryClient.js';
import { isAndroidSession } from './utils/dailySession.js';
import './styles/globals.css';
import './styles/responsive-system.css';
import './components/shared/shared.css';
import './anvatrix/anvatrix.css';
import './anvatrix/pilot-theme.css';
import './anvatrix/pilot-interior-controls.css';

if (isAndroidSession()) document.documentElement.dataset.platform = 'android';

/* ONE <Toaster> for the whole app (MASTER_COMPONENTS #20 forbids a second),
   and it stays above the drawer scrim. What changes below 768px is its
   PLACEMENT, not its stacking order: at phone widths a full-height drawer's
   header sits at the top of the screen, so a top-center toast covered it (the
   vendor "Advance Orders" reminder over the dispatch drawer header,
   u019-dispatch-drawer-vendor-360.png). Bottom-center leaves the header alone
   and the toast still visible. Desktop keeps top-center, where a drawer is a
   side panel and nothing is covered.
   On a phone the bottom of the screen is the bottom nav with the page's
   action bar over it, or a drawer's footer, and a toast at the bottom edge
   hid Confirm / Reject and Save changes for its whole duration (the vendor
   reminder: 9 seconds). A phone toast rises above that stack instead. */
const PHONE_TOAST_CLEARANCE = {
    bottom: 'calc(var(--bottomnav-height) + var(--control-lg) + var(--space-2) * 2 + var(--space-4) + var(--bottom-inset, 0px))',
};
const AppToaster = () => {
    const compact = useCompactView();
    return (
        <Toaster
            position={compact ? 'bottom-center' : 'top-center'}
            containerStyle={compact ? PHONE_TOAST_CLEARANCE : undefined}
            toastOptions={{ className: 't-toast', duration: 4000 }}
        />
    );
};

ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
        <BrowserRouter>
            <AuthProvider>
                <QueryClientProvider client={queryClient}>
                    <CartProvider>
                        {/* GAP-08: the outermost boundary. AppShell has its own
                            (the sidebar survives there); this one covers Login,
                            Forgot password, Unauthorized and anything that
                            throws before the shell mounts, so a failed chunk
                            never leaves a blank white page. It sits inside
                            BrowserRouter, so it can reset on a route change.
                            <AppToaster /> stays outside it: toasts must keep
                            working while the recovery block is on screen. */}
                        <RouteErrorBoundary>
                            <App />
                        </RouteErrorBoundary>
                        <AppToaster />
                    </CartProvider>
                </QueryClientProvider>
            </AuthProvider>
        </BrowserRouter>
    </React.StrictMode>
);
