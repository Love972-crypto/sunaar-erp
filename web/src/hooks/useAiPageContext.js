import { useLayoutEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { stableAiValue, useAiAssistant } from '../context/AiAssistantContext.jsx';

/** Register applied report filters, never raw records or browser credentials. */
export function useAiPageContext(context) {
    const assistant = useAiAssistant();
    const owner = useRef(Symbol('ai-page'));
    const { pathname, search } = useLocation();
    const signature = stableAiValue(context || null);
    const snapshot = useMemo(() => JSON.parse(signature), [signature]);
    const registerPage = assistant?.registerPage;

    useLayoutEffect(() => {
        if (!registerPage || !snapshot?.pageKey) return undefined;
        return registerPage(owner.current, `${pathname}${search}`, snapshot);
    }, [registerPage, pathname, search, snapshot]);
}

export default useAiPageContext;
