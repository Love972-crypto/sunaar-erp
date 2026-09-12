import { useCallback, useEffect, useRef, useState } from 'react';

// A target editor can save, import, copy or lock the same monthly config.
// Keep those existing operations exclusive without changing their payloads.
export const useTargetOperation = () => {
    const pending = useRef(false);
    const mounted = useRef(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const start = useCallback(() => {
        if (pending.current) return false;
        pending.current = true;
        if (mounted.current) { setBusy(true); setError(''); }
        return true;
    }, []);
    const finish = useCallback(() => {
        pending.current = false;
        if (mounted.current) setBusy(false);
    }, []);
    const fail = useCallback((message) => {
        if (mounted.current) setError(message || 'Could not complete this action. Your changes are kept; try again.');
    }, []);
    return { busy, error, start, finish, fail };
};
