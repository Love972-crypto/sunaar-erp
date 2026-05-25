/* ───────────────────────────────────────────────────────────────────────
   CartContext — session cart for the vendor catalog (manager side).

   Items are kept in localStorage so navigating away (sidebar click,
   page reload, accidental refresh) doesn't drop the cart. Items can
   span multiple vendors; the cart drawer groups them and emits one
   order per vendor on "Send order".

   Shape:  { [productId]: { product, qty } }
   product carries the minimal data needed in the cart UI
   (vendor_id, vendor_name, name, vendor_tag_id, primary_photo_url,
   stock_pcs, master_category, net_weight, diamond_carat).
   ─────────────────────────────────────────────────────────────────── */

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

const CartContext = createContext(null);
const STORAGE_KEY = 'sunaar.vendor.cart.v1';

const readInitial = () => {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const obj = raw ? JSON.parse(raw) : null;
        if (!obj || typeof obj !== 'object') return {};
        return obj;
    } catch {
        return {};
    }
};

export const CartProvider = ({ children }) => {
    const [cart, setCart] = useState(readInitial);

    /* Persist on every change. Small payload (handful of products), so
       no debouncing needed. */
    useEffect(() => {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cart)); }
        catch (_) { /* quota exceeded — silently ignore, in-memory still works */ }
    }, [cart]);

    /* Cross-tab sync — if cart updated in another tab, mirror it here. */
    useEffect(() => {
        const onStorage = (e) => {
            if (e.key !== STORAGE_KEY) return;
            try { setCart(e.newValue ? JSON.parse(e.newValue) : {}); }
            catch (_) { /* ignore corrupt */ }
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, []);

    const addItem = useCallback((product, qty = 1) => {
        if (!product?.id) return;
        const safeQty = Math.max(1, Math.round(Number(qty) || 1));
        const stock = Math.max(1, Math.round(Number(product.stock_pcs || 1)));
        setCart((c) => ({
            ...c,
            [product.id]: {
                product: {
                    id: product.id,
                    vendor_id: product.vendor_id,
                    vendor_name: product.vendor_name,
                    contact_person: product.contact_person || null,
                    name: product.name,
                    vendor_tag_id: product.vendor_tag_id,
                    master_category: product.master_category,
                    net_weight: product.net_weight,
                    diamond_carat: product.diamond_carat ?? null,
                    primary_photo_url: product.primary_photo_url || null,
                    stock_pcs: stock,
                },
                qty: Math.min(safeQty, stock),
            },
        }));
    }, []);

    const updateQty = useCallback((productId, nextQty) => {
        setCart((c) => {
            const entry = c[productId];
            if (!entry) return c;
            const stock = entry.product.stock_pcs || 1;
            const q = Math.max(1, Math.min(stock, Math.round(Number(nextQty) || 1)));
            if (q === entry.qty) return c;
            return { ...c, [productId]: { ...entry, qty: q } };
        });
    }, []);

    const removeItem = useCallback((productId) => {
        setCart((c) => {
            if (!(productId in c)) return c;
            const next = { ...c };
            delete next[productId];
            return next;
        });
    }, []);

    const clear = useCallback(() => setCart({}), []);

    /* Drop only the items belonging to the vendors we just sent orders
       for — leaves any other vendors' selections in place. */
    const clearVendors = useCallback((vendorIds) => {
        const drop = new Set(vendorIds.map((v) => Number(v)));
        setCart((c) => {
            const next = {};
            for (const [k, v] of Object.entries(c)) {
                if (!drop.has(Number(v.product.vendor_id))) next[k] = v;
            }
            return next;
        });
    }, []);

    const value = useMemo(() => {
        const items = Object.values(cart);
        const itemCount = items.length;
        const totalPcs = items.reduce((sum, it) => sum + it.qty, 0);

        /* Group by vendor for the drawer + per-vendor "Send order" action. */
        const byVendor = new Map(); // vendor_id → { vendor_name, items[] }
        for (const it of items) {
            const vId = it.product.vendor_id;
            const bucket = byVendor.get(vId) || {
                vendor_id: vId,
                vendor_name: it.product.vendor_name,
                contact_person: it.product.contact_person,
                items: [],
            };
            bucket.items.push(it);
            byVendor.set(vId, bucket);
        }

        return {
            cart, items, itemCount, totalPcs,
            byVendor: Array.from(byVendor.values()),
            has: (id) => id in cart,
            qtyOf: (id) => cart[id]?.qty || 0,
            addItem, updateQty, removeItem, clear, clearVendors,
        };
    }, [cart, addItem, updateQty, removeItem, clear, clearVendors]);

    return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
};

export const useCart = () => {
    const ctx = useContext(CartContext);
    if (!ctx) throw new Error('useCart must be used inside <CartProvider>');
    return ctx;
};
