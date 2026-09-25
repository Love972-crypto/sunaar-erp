// Isolated, synthetic Figma reference. No real storage, session, API or SSE.
// This test-only entry is not imported by the production app.
import React from 'react';
import ReactDOM from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import axios from 'axios';
import { api } from '../../src/api/client.js';
import { queryClient } from '../../src/api/queryClient.js';
import { AuthProvider } from '../../src/context/AuthContext.jsx';
import { CartProvider } from '../../src/context/CartContext.jsx';
import App from '../../src/App.jsx';
import paymentFixture from './figma-payments.json';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
// The app entry (src/main.jsx) loads the anvatrix layer last; styles/auth.css and
// styles/sales-overview.css were retired with the batch-18 design (anvatrix.css imports legacy-controls).
import '../../src/anvatrix/anvatrix.css';

const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Design Fixture' };
const designView = new URLSearchParams(location.search).get('view');
const designState = new URLSearchParams(location.search).get('state');
const trainingResources = [
    { title: 'Gold care essentials', topic: 'Product knowledge', resourceType: 'video', durationSeconds: 480, description: 'Explain everyday care and safe cleaning to customers.', status: 'published' },
    { title: 'Showroom opening checklist', topic: 'Operations', resourceType: 'pdf', description: 'A practical checklist for the start of each trading day.', status: 'published' },
    { title: 'Customer follow-up guide', topic: 'Customer care', resourceType: 'document', description: 'Plan a clear next step and record the customer conversation.', status: 'published' },
    { title: 'Stock handover basics', topic: 'Operations', resourceType: 'pdf', description: 'Review a handover and report any unmatched stock.', status: 'published' },
    { title: 'New colleague orientation', topic: 'General', resourceType: 'document', description: 'Draft resource awaiting review before publication.', status: 'draft' },
    { title: 'Previous season reference', topic: 'General', resourceType: 'pdf', description: 'Archived resource retained with its engagement history.', status: 'archived' },
].map((row, index) => ({ id: index + 1, durationSeconds: null, sourceName: `${row.title}.pdf`, updatedAt: '2026-09-13T06:30:00Z',
    revision: `${101 + index}:20260913063000.123456`, ...row }));
const values = new Map([['sunaar.token', 'isolated-design-fixture'], ['sunaar.user', JSON.stringify(user)]]);
Object.defineProperty(window, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(String(key)) ?? null,
    setItem: (key, value) => values.set(String(key), String(value)),
    removeItem: key => values.delete(String(key)), clear: () => values.clear(),
    key: index => [...values.keys()][index] ?? null, get length() { return values.size; },
} });
window.EventSource = class { close() {} addEventListener() {} removeEventListener() {} };
const originalFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.pathname.startsWith('/api/')) return Promise.reject(new Error('Live API disabled in design fixture'));
    return originalFetch(input, init);
};
// LiveEventsProvider mints its stream ticket with bare axios, not `api`; keep that synthetic-token POST in the page too.
axios.defaults.adapter = async () => { throw new Error('Live API disabled in design fixture'); };
api.defaults.adapter = async config => {
    const requestUrl = new URL(config.url, location.origin);
    const endpoint = requestUrl.pathname;
    if (config.method && config.method.toLowerCase() !== 'get') throw new Error('Writes are disabled in the Figma reference');
    let data = { rows: [], data: [], total: 0 };
    if (endpoint === '/auth/me') data = { user };
    if (endpoint === '/payments/insights') data = structuredClone(paymentFixture);
    if (endpoint === '/training/resources') {
        if (designState === 'loading') return new Promise(() => {});
        if (designState === 'error') {
            const error = new Error('Training resources are temporarily unavailable. Try again.');
            error.response = { status: 503, data: { message: error.message } };
            throw error;
        }
        const status = requestUrl.searchParams.get('status') || 'published';
        const rows = designState === 'empty' ? [] : trainingResources.filter(row => status === 'all' || row.status === status);
        const page = Number(requestUrl.searchParams.get('page') || 1);
        // The catalogue decoder requires the app's page size (PAGINATION_PAGE_SIZE = 50) and a matching page count.
        data = { data: structuredClone(rows.slice((page - 1) * 50, page * 50)), pagination: { page, perPage: 50, total: rows.length, pages: Math.max(1, Math.ceil(rows.length / 50)) } };
    }
    if (/^\/training\/resources\/\d+$/.test(endpoint)) data = { data: structuredClone(trainingResources.find(row => row.id === Number(endpoint.split('/').at(-1)))) };
    if (endpoint === '/payments/showrooms') data = { showrooms: [
        { id: 900001, code: 'QA1', name: 'Synthetic Payment Showroom', active_since: '2020-01-01' },
        { id: 900002, code: 'QA2', name: 'Synthetic Registered Showroom', active_since: null },
        { id: 900003, code: 'QA3', name: 'Synthetic Missing Showroom', active_since: '2020-01-01' },
        { id: 900004, code: 'QA4', name: 'Synthetic Zero Showroom', active_since: '2020-01-01' },
    ] };
    return { data, status: 200, statusText: 'Fixture', headers: {}, config };
};
ReactDOM.createRoot(document.getElementById('root')).render(
    <MemoryRouter initialEntries={[designView === 'training-library' ? '/training' : designView === 'training-manage' ? '/training/manage' : '/payments/dashboard?from=2026-08-01&to=2026-08-31']}>
        <AuthProvider><QueryClientProvider client={queryClient}><CartProvider><App /></CartProvider></QueryClientProvider></AuthProvider>
    </MemoryRouter>
);
