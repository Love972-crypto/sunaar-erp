import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../../context/AuthContext.jsx';

const observedClients = new WeakSet();
function watchDrafts(client) {
    if (observedClients.has(client)) return;
    observedClients.add(client);
    const warn = (event) => { event.preventDefault(); event.returnValue = ''; };
    let attached = false;
    const update = () => {
        const dirty = client.getQueryCache().findAll({ queryKey: ['crm-draft'] }).some((query) => Boolean(query.state.data));
        if (dirty === attached) return;
        attached = dirty;
        if (dirty) window.addEventListener('beforeunload', warn);
        else window.removeEventListener('beforeunload', warn);
    };
    // The cache lives for the app session; keep the reload warning active even
    // after the draft's route unmounts. Logout cache clearing removes it.
    client.getQueryCache().subscribe(update);
    update();
}

// Volatile, account-scoped drafts survive route changes without storing customer
// notes on disk. AuthProvider clears the shared query cache on account changes.
export function useCustomerDraft(kind, id) {
    const { user } = useAuth();
    const client = useQueryClient();
    const key = ['crm-draft', user?.account_type, user?.id ?? user?.sub, kind, String(id || '')];
    const query = useQuery({ queryKey: key, queryFn: () => null, enabled: false, staleTime: Infinity, gcTime: Infinity });
    useEffect(() => { watchDrafts(client); }, [client]);
    return {
        draft: query.data || null,
        saveDraft: (value) => client.setQueryData(key, value),
        clearDraft: () => client.setQueryData(key, null),
    };
}
