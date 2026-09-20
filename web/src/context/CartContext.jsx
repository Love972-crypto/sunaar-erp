/* ───────────────────────────────────────────────────────────────────────
   CartContext — session cart for the vendor catalog (manager side).

   Items are kept in localStorage so navigating away (sidebar click,
   page reload, accidental refresh) doesn't drop the cart. Items can
   span multiple vendors; the cart drawer groups them and emits one
   order per vendor on "Send order".

   Shape:  { [productId]: { product, qty } }
   product carries the minimal data needed in the cart UI
   (vendor_id, vendor_name, name, vendor_tag_id, primary_photo_url,
   stock_pcs, available_pcs — the pieces free to order, OQ-11 —,
   master_category, net_weight, diamond_carat).
   ─────────────────────────────────────────────────────────────────── */

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useAuth } from './AuthContext.jsx';
import { cartStorageKey, sanitizeCart, validateCartLine } from '../utils/cartQuantity.js';

const CartContext = createContext(null);

const readInitial = (storageKey) => {
    if (!storageKey) return {};
    try {
        const raw = localStorage.getItem(storageKey);
        const obj = raw ? JSON.parse(raw) : null;
        return sanitizeCart(obj);
    } catch {
        return {};
    }
};

// The keyed inner provider cannot render or persist a previous actor's cart
// during a session switch. The unowned v1 cart is deliberately not adopted.
export const CartProvider = ({ children }) => {
    const { user } = useAuth();
    const storageKey = cartStorageKey(user);
    return <ScopedCartProvider key={storageKey || 'signed-out'} storageKey={storageKey}>{children}</ScopedCartProvider>;
};

const ScopedCartProvider = ({ children, storageKey }) => {
    const [cart, setCart] = useState(() => readInitial(storageKey));

    /* Persist on every change. Small payload (handful of products), so
       no debouncing needed. */
    useEffect(() => {
        if (!storageKey) return;
        try { localStorage.setItem(storageKey, JSON.stringify(cart)); }
        catch (_) { /* quota exceeded — silently ignore, in-memory still works */ }
    }, [cart, storageKey]);

    /* Cross-tab sync — if cart updated in another tab, mirror it here. */
    useEffect(() => {
        const onStorage = (e) => {
            if (!storageKey || (e.key !== storageKey && e.key !== null)) return;
            try { setCart(sanitizeCart(e.newValue ? JSON.parse(e.newValue) : {})); }
            catch (_) { /* ignore corrupt */ }
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, [storageKey]);

    const addItem = useCallback((product, qty = 1) => {
        if (!storageKey) return { ok: false, message: 'Sign in before adding items to the cart.' };
        const validation = validateCartLine(product, qty);
        if (!validation.ok) return validation;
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
                    stock_pcs: validation.stock,
                    /* OQ-11 (U177): the pieces free to order; the cart caps on them. */
                    available_pcs: validation.available,
                    order_branch_id: product.order_branch_id || null,
                    norm_scope_id: product.norm_scope_id || null,
                    /* D-Norm-coverage-to-order-t-7 (DESIGN-R1-G5-FU5): the slab
                       travels on the line itself, so the cart's norm-cap check
                       does not depend on normCartScopes.js browser storage,
                       which a cleared or private profile simply does not have.
                       sanitizeCart spreads ...entry.product, so it survives a
                       reload and cross-tab sync unchanged. */
                    norm_slab_id: product.norm_slab_id || null,
                },
                qty: validation.qty,
            },
        }));
        return validation;
    }, [storageKey]);

    const updateQty = useCallback((productId, nextQty) => {
        const current = cart[productId];
        if (!current) return { ok: false, message: 'This item is no longer in the cart.' };
        const validation = validateCartLine(current.product, nextQty);
        if (!validation.ok) return validation;
        setCart((c) => {
            const entry = c[productId];
            if (!entry) return c;
            const q = validation.qty;
            if (q === entry.qty) return c;
            return { ...c, [productId]: { ...entry, qty: q } };
        });
        return validation;
    }, [cart]);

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
