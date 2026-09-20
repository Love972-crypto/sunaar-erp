import React, { useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider, useAuth } from '../../src/context/AuthContext.jsx';
import { CartProvider, useCart } from '../../src/context/CartContext.jsx';
import { queryClient } from '../../src/api/queryClient.js';
import { api } from '../../src/api/client.js';
import AppButton from '../../src/components/shared/AppButton.jsx';

const subscribe = listener => queryClient.getQueryCache().subscribe(listener);
const snapshot = () => queryClient.getQueryCache().getAll().length;
function SessionFixture() {
    const { user, loading, login, logout } = useAuth();
    const cart = useCart();
    const [cartMessage, setCartMessage] = useState('');
    const cached = useSyncExternalStore(subscribe, snapshot);
    return <main>
        <h1>Isolated session fixture</h1>
        <p>All requests are intercepted by the verification runner.</p>
        <output data-testid="actor">{loading ? 'loading' : user?.id || 'signed-out'}</output>
        <output data-testid="cart-count">{cart.itemCount}</output>
        <output data-testid="cart-pcs">{cart.totalPcs}</output>
        <output data-testid="cart-message">{cartMessage}</output>
        <output data-testid="cache-count">{cached}</output>
        <AppButton onClick={() => login({ fixtureActor: 'A' })}>Login A</AppButton>
        <AppButton onClick={() => login({ fixtureActor: 'B' })}>Login B</AppButton>
        <AppButton onClick={logout}>Logout fixture</AppButton>
        <AppButton onClick={() => queryClient.setQueryData(['private-fixture'], { actor: user?.id })}>Seed private cache</AppButton>
        <AppButton onClick={() => cart.addItem({ id: 900001, name: 'Synthetic product', vendor_id: 900001, stock_pcs: 2 })}>Add fixture item</AppButton>
        <AppButton onClick={() => setCartMessage(cart.addItem({ id: 900003, vendor_id: 900001, stock_pcs: null }).message)}>Add unknown stock</AppButton>
        <AppButton onClick={() => setCartMessage(cart.updateQty(900001, 1.5).message)}>Set fractional quantity</AppButton>
        <AppButton onClick={() => setCartMessage(cart.updateQty(900001, 3).message)}>Exceed available stock</AppButton>
        <AppButton onClick={() => api.get('/fixture-delayed').catch(() => {})}>Start delayed request</AppButton>
    </main>;
}
createRoot(document.getElementById('root')).render(<AuthProvider><CartProvider><SessionFixture /></CartProvider></AuthProvider>);
