import { useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

const generations = new WeakMap();
const observedClients = new WeakMap();


// The query object identifies a session; a generation identifies one operation.
// Neither an old request's result nor its finally block may affect a new owner.
export function createOwnedDraftSession(client, key, empty, sanitize, owner) {
    const read = () => client.getQueryData(key) || empty();
    const current = (ticket) => Boolean(owner && client.getQueryCache().find({ queryKey: key, exact: true }) === owner
        && (!ticket || (ticket.owner === owner && ticket.generation === (generations.get(owner) || 0))));
    const write = (patch) => client.setQueryData(key, value => {
        const state = value || empty();
        return sanitize({ ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
    });
    const update = (patch, ticket) => {
        if (!current(ticket) || (!ticket && read().operation)) return false;
        write(patch); return true;
    };
    const begin = (operation, submitted = null) => {
        if (!current() || read().operation) return null;
        const generation = (generations.get(owner) || 0) + 1;
        generations.set(owner, generation);
        write({ operation, submitted });
        return { owner, generation };
    };
    const reset = (ticket) => {
        if (!current(ticket) || (!ticket && read().operation)) return false;
        generations.set(owner, (generations.get(owner) || 0) + 1);
        client.setQueryData(key, null); return true;
    };
    return { read, current, update, begin, reset,
        setter: name => value => update(state => ({ [name]: typeof value === 'function' ? value(state[name]) : value })),
        finish: ticket => ticket ? update({ operation: '', submitted: null }, ticket) : false };
}

function watchDrafts(client, prefix) {
    const signature = JSON.stringify(prefix);
    if (!observedClients.has(client)) observedClients.set(client, new Set());
    if (observedClients.get(client).has(signature)) return;
    observedClients.get(client).add(signature);
    let attached = false;
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    const update = () => {
        const needed = client.getQueryCache().findAll({ queryKey: prefix })
            .some(query => Boolean(query.state.data?.dirty || query.state.data?.operation));
        if (needed === attached) return;
        attached = needed;
        if (needed) window.addEventListener('beforeunload', warn);
        else window.removeEventListener('beforeunload', warn);
    };
    // Session cache clearing also removes the warning while this route is away.
    client.getQueryCache().subscribe(update); update();
}

export function useOwnedDraft(queryKey, empty, sanitize, prefix = queryKey.slice(0, 2)) {
    const client = useQueryClient();
    const signature = JSON.stringify(queryKey);
    const prefixSignature = JSON.stringify(prefix);
    const key = useMemo(() => queryKey, [signature]); // Stable ownership across equivalent renders.
    const { data } = useQuery({ queryKey: key, enabled: false, queryFn: () => null,
        initialData: null, staleTime: Infinity, gcTime: Infinity });
    const owner = client.getQueryCache().find({ queryKey: key, exact: true });
    const session = useMemo(() => createOwnedDraftSession(client, key, empty, sanitize, owner), [client, key, empty, sanitize, owner]);
    const mounted = useRef(false);
    useEffect(() => { mounted.current = true; watchDrafts(client, prefix); return () => { mounted.current = false; }; }, [client, prefixSignature]);
    return { ...session, state: data || empty(), visible: () => mounted.current && session.current() };
}
