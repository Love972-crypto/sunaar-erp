import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import { AuthProvider, useAuth } from '../../src/context/AuthContext.jsx';
import { queryClient } from '../../src/api/queryClient.js';
import { AppButton } from '../../src/components/shared/index.js';
import StockDrilldownModal from '../../src/components/stock/StockDrilldownModal.jsx';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
// The real app entry (src/main.jsx) loads the anvatrix layer last; the drawer and RecordList live there.
import '../../src/anvatrix/anvatrix.css';

const Fixture = () => {
    const [open, setOpen] = useState(false), [present, setPresent] = useState(true);
    const [selection, setSelection] = useState({ cat: 'gold-plain', date: '2026-09-13', unit: 'g', filters: { product: 'Fixture Ring', slabMin: 0, slabMax: 10 } });
    const auth = useAuth();
    useEffect(() => { window.drillQA = { open: () => setOpen(true), close: () => setOpen(false), setSelection, setPresent,
        clearCache: () => queryClient.clear(), login: auth.login, logout: auth.logout }; });
    return <><AppButton onClick={() => setOpen(true)}>Open stock details</AppButton>
        {present && <StockDrilldownModal open={open} onClose={() => setOpen(false)} {...selection} allowExport
            title={`${selection.filters.product} stock details`} subtitle="Isolated source coverage and exact tag details fixture"/>}
        <Toaster toastOptions={{ duration: 2000 }}/></>;
};
createRoot(document.getElementById('root')).render(<React.StrictMode><AuthProvider><QueryClientProvider client={queryClient}><Fixture/></QueryClientProvider></AuthProvider></React.StrictMode>);
