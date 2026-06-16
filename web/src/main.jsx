import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';

import App from './App.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { CartProvider } from './context/CartContext.jsx';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './api/queryClient.js';
import './styles/globals.css';
import './styles/responsive-system.css';
import './components/shared/shared.css';
import './styles/daily-ledger.css';
import './styles/auth.css';
import './styles/shell.css';
import './styles/sales-overview.css';

ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
        <BrowserRouter>
            <AuthProvider>
                <QueryClientProvider client={queryClient}>
                    <CartProvider>
                        <App />
                        <Toaster
                            position="top-center"
                            toastOptions={{ className: 't-toast', duration: 4000 }}
                        />
                    </CartProvider>
                </QueryClientProvider>
            </AuthProvider>
        </BrowserRouter>
    </React.StrictMode>
);
