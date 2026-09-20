import { useEffect, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryClient } from '../../api/queryClient.js';
import { orgApi } from '../../api/org.js';
import { filterAllowedBranches } from '../../utils/permissions.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { normMfgActorKey, emptyMfgEditor, decodeMfgGrid, mfgDraftPayload, mfgCellKey,
    mfgPieceInput, confirmMfgSave, retainedMfgContext, decodeMfgCurrent, applyMfgCurrent } from './normMfgEditorModel.js';

export const retainedNormMfgContext = (user, main) => retainedMfgContext(
    queryClient.getQueryCache().findAll({ queryKey: ['stock', 'mfg-editor'] }), normMfgActorKey(user), main);

const watchedClients = new WeakSet();
function watchDrafts(client) {
    if (watchedClients.has(client)) return;
    watchedClients.add(client);
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    let listening = false;
    const sync = () => {
        const needed = client.getQueryCache().findAll({ queryKey: ['stock', 'mfg-editor'] })
            .some(query => query.state.data?.saving || Object.keys(query.state.data?.dirty || {}).length);
        if (needed === listening) return;
        listening = needed;
        window[needed ? 'addEventListener' : 'removeEventListener']('beforeunload', warn);
    };
    client.getQueryCache().subscribe(sync);
    sync();
}

export function useNormMfgEditor({ user, main, productId, date, enabled, canEdit }) {
    const actor = normMfgActorKey(user);
    const key = useMemo(() => ['stock', 'mfg-editor', actor, main, String(productId || ''), date], [actor, main, productId, date]);
    const visibleKey = useRef(key), mounted = useRef(true);
    visibleKey.current = key;
    const isVisible = () => mounted.current && visibleKey.current === key;
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const { data: state } = useQuery({ queryKey: key, enabled: false, queryFn: emptyMfgEditor,
        initialData: emptyMfgEditor, staleTime: Infinity, gcTime: Infinity });
    const owner = queryClient.getQueryCache().find({ queryKey: key, exact: true });
    const isCurrent = () => queryClient.getQueryCache().find({ queryKey: key, exact: true }) === owner;
    const read = () => queryClient.getQueryData(key) || emptyMfgEditor();
    const update = patch => {
        if (!isCurrent()) return;
        queryClient.setQueryData(key, current => ({ ...current, ...(typeof patch === 'function' ? patch(current) : patch) }));
    };
    const reload = async () => {
        if (!productId || !isCurrent() || read().saving || Object.keys(read().dirty).length) return;
        const revision = read().loadRevision + 1;
        update({ loading: true, error: '', loadRevision: revision });
        try {
            const raw = await orgApi.mfgGrid(productId, date);
            if (!isCurrent() || read().loadRevision !== revision) return;
            const grid = decodeMfgGrid(raw, productId, main);
            update({ grid: { ...grid, branches: filterAllowedBranches(user, grid.branches) }, error: '' });
        } catch (error) {
            if (isCurrent() && read().loadRevision === revision) update({ error: getApiErrorMessage(error, 'Could not load MFG norms. Retry without losing your changes.') });
        } finally { if (isCurrent() && read().loadRevision === revision) update({ loading: false }); }
    };
    useEffect(() => { watchDrafts(queryClient); }, []);
    useEffect(() => { if (enabled) reload(); }, [actor, main, productId, date, enabled]);

    const discard = () => { if (!read().saving) update({ dirty: {}, editing: false, saveError: '', conflict: null, cellErrors: {} }); };
    const setEditing = editing => { if (!read().loading && !read().saving && !read().error && canEdit && read().grid) update({ editing }); };
    const setCell = (mfgId, slabId, branchId, raw) => {
        if (!canEdit || !read().editing || read().saving || read().loading || read().conflict || !isCurrent()) return;
        if (!mfgPieceInput(raw)) return 'Enter a non-negative whole number of pieces.';
        const cell = mfgCellKey(mfgId, slabId, branchId);
        update(current => ({ dirty: { ...current.dirty, [cell]: raw }, cellErrors: { ...current.cellErrors, [cell]: '' }, saveError: '' }));
    };
    /* `reason` is the norm change reason from the page's reason drawer; the
       server requires it for any changed cell. A call without one (the page's
       validation-only call) still marks invalid cells before anything is sent. */
    const save = async (reason) => {
        if (!canEdit || !isCurrent() || read().saving || read().loading || read().conflict || !read().editing) return { ignored: true };
        // Snapshot date changes the comparison, not the identity of editable norms.
        if (queryClient.getQueryCache().findAll({ queryKey: key.slice(0, 5) }).some(query => query !== owner && query.state.data?.saving)) {
            update({ saveError: 'A save for this product is still pending on another snapshot date. Wait for its result before saving again.' });
            return { failed: true };
        }
        const snapshot = read(), { items, errors } = mfgDraftPayload(snapshot.dirty, snapshot.grid);
        if (Object.keys(errors).length) { update({ cellErrors: errors, saveError: Object.values(errors)[0] }); return { invalid: Object.keys(errors)[0] }; }
        if (!items.length) return { ignored: true };
        update({ saving: true, saveError: '', cellErrors: {} });
        try {
            const result = await orgApi.mfgSaveValues(items, reason);
            if (!isCurrent()) return { ignored: true };
            const cells = confirmMfgSave(result, items);
            update({ grid: applyMfgCurrent(snapshot.grid, cells), dirty: {}, editing: false, conflict: null });
            queryClient.invalidateQueries({ queryKey: ['stock', 'cat-norms'] });
            return { saved: items.length };
        } catch (error) {
            if (error.response?.data?.code === 'MFG_NORM_CONFLICT') {
                try {
                    const current = decodeMfgCurrent(error.response.data.current, items);
                    update({ conflict: { current, submitted: items }, saveError: 'Saved MFG norms changed. Review the saved values and your draft before continuing.' });
                } catch (invalid) { update({ saveError: invalid.message }); }
                return { failed: true };
            }
            update({ saveError: !error.response && (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT' || error.code === 'ERR_NETWORK')
                ? 'The save result is unknown. Your MFG changes are retained. Check the current norms before deciding whether to retry.'
                : getApiErrorMessage(error, 'Save was not confirmed. Your MFG changes are retained; retry after checking the result.') });
            return { failed: true };
        } finally { update({ saving: false }); }
    };
    const resolveConflict = keepDraft => {
        if (!isCurrent() || read().saving || !read().conflict) return;
        const current = read();
        update({ grid: applyMfgCurrent(current.grid, current.conflict.current), conflict: null, saveError: '',
            ...(keepDraft ? {} : { dirty: {}, editing: false, cellErrors: {} }) });
    };
    return { state, read, reload, discard, setEditing, setCell, save, resolveConflict, isCurrent, isVisible, scopeKey: JSON.stringify(key) };
}
