import {
    createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
} from 'react';
import { matchRoutes, useLocation } from 'react-router-dom';
import { aiApi } from '../api/ai.js';
import { useAuth } from './AuthContext.jsx';

const AiAssistantContext = createContext(null);
const EMPTY_PAGINATION = { page: 1, perPage: 15, total: 0, pages: 0 };

export function stableAiValue(value) {
    const sort = (entry) => {
        if (Array.isArray(entry)) return entry.map(sort);
        if (entry && typeof entry === 'object') return Object.fromEntries(
            Object.keys(entry).sort().filter((key) => entry[key] !== undefined)
                .map((key) => [key, sort(entry[key])]),
        );
        return entry;
    };
    return JSON.stringify(sort(value ?? null));
}

const newRequestId = () => {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    if (!globalThis.crypto?.getRandomValues) return null;
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const isCancelled = (error) => error?.code === 'ERR_CANCELED' || error?.name === 'AbortError';
const isExpired = (conversation, now = Date.now()) => {
    const expires = Date.parse(conversation?.expiresAt);
    // Missing expiry is not permission to keep sensitive conversation content.
    return !Number.isFinite(expires) || expires <= now;
};

function friendlyError(error, operation) {
    const status = error?.response?.status;
    if (status === 403 || status === 401) return {
        kind: 'denied', operation, retryable: false,
        message: 'You do not have access to this chat or its page data.',
    };
    if (status === 404 || status === 410) return {
        kind: 'expired', operation, retryable: false,
        message: 'This chat is no longer available. Chats are automatically deleted after 7 days.',
    };
    if (status === 409) return {
        kind: 'context', operation, retryable: true,
        message: 'The chat context changed. Start a new chat for the current report filters.',
    };
    if (status === 429) {
        // A provider quota failure is NOT this workspace's own request budget.
        // Telling the user to "wait a moment" sends them into an endless retry
        // loop when the real fix is an administrator topping up Gemini billing.
        if (error?.response?.data?.code === 'AI_PROVIDER_RATE_LIMITED') return {
            kind: 'rate', operation, retryable: true,
            message: 'The AI service is out of quota. If this keeps happening, an administrator needs to check the Gemini API billing.',
        };
        // The server already tells us how long to wait; a vague "wait a moment"
        // leaves the user guessing between ten seconds and ten minutes.
        const seconds = Number(error?.response?.data?.retry_after_seconds);
        const wait = !Number.isFinite(seconds) || seconds < 1 ? ''
            : seconds < 60 ? ` Try again in ${Math.ceil(seconds)} seconds.`
                : ` Try again in about ${Math.ceil(seconds / 60)} minute${Math.ceil(seconds / 60) === 1 ? '' : 's'}.`;
        return {
            kind: 'rate', operation, retryable: true,
            message: `AI has reached its request limit.${wait || ' Wait a moment, then try again.'}`,
        };
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) return {
        kind: 'offline', operation, retryable: true,
        message: 'You are offline. Reconnect, then try again. Your question is still here.',
    };
    if (status === 400 || status === 422) return {
        kind: 'validation', operation, retryable: false,
        message: 'This question or report context could not be accepted. Start a new chat and try a shorter question.',
    };
    return {
        kind: 'unavailable', operation, retryable: true,
        message: operation === 'send'
            ? 'The reply could not be completed. Your question is still here; try again.'
            : operation === 'delete' ? 'The chat could not be deleted. Try again.'
                : 'Your chats could not be loaded. Try again.',
    };
}

const emptyWorkspace = (key) => ({
    key, conversation: null, messages: [], conversations: [], pagination: EMPTY_PAGINATION,
    historyLoaded: false, loadingHistory: false, loadingConversation: false,
    sending: false, deleting: false, error: null, failedRequest: null, notice: '',
    restoreStatus: 'idle', accessDenied: false,
});

export function AiAssistantProvider({ children }) {
    const { user } = useAuth();
    const { pathname, search } = useLocation();
    const routeKey = `${pathname}${search}`;
    const actorKey = stableAiValue(user ? {
        id: user.id, accountType: user.account_type, role: user.role,
        branchIds: [...(user.branch_ids || [])].map(String).sort(),
        branchId: user.branch_id, employeeCode: user.emp_code, employeeId: user.employee_id,
    } : null);
    const [open, setOpen] = useState(false);
    const [registration, setRegistration] = useState(null);
    const [statusState, setStatusState] = useState({ actorKey: '', loading: true, data: null, error: null });
    const statusRef = useRef(null);
    const actorRef = useRef(actorKey);
    actorRef.current = actorKey;

    const loadStatus = useCallback(async () => {
        statusRef.current?.abort();
        if (!user) return;
        if (user.role === 'vendor') {
            setStatusState({ actorKey, loading: false, data: null,
                error: { kind: 'denied', operation: 'status', retryable: false, message: 'AI assistance is available to internal staff.' } });
            return;
        }
        if (!globalThis.crypto?.randomUUID && !globalThis.crypto?.getRandomValues) {
            setStatusState({ actorKey, loading: false, data: null,
                error: { kind: 'unsupported', operation: 'status', retryable: false,
                    message: 'Open this app in a supported secure browser to use AI chat.' } });
            return;
        }
        const controller = new AbortController();
        statusRef.current = controller;
        setStatusState({ actorKey, loading: true, data: null, error: null });
        try {
            const data = await aiApi.status(controller.signal);
            if (!controller.signal.aborted && actorRef.current === actorKey) {
                setStatusState({ actorKey, loading: false, data, error: null });
            }
        } catch (error) {
            if (!isCancelled(error) && actorRef.current === actorKey) {
                setStatusState({ actorKey, loading: false, data: null, error: friendlyError(error, 'status') });
            }
        }
    }, [actorKey, Boolean(user)]);

    useEffect(() => {
        void loadStatus();
        return () => statusRef.current?.abort();
    }, [loadStatus]);

    const registerPage = useCallback((owner, registeredRoute, context) => {
        setRegistration({ owner, routeKey: registeredRoute, context });
        return () => setRegistration((current) => current?.owner === owner ? null : current);
    }, []);

    const status = statusState.actorKey === actorKey ? statusState
        : { actorKey, loading: true, data: null, error: null };
    const page = useMemo(() => {
        const manifest = Array.isArray(status.data?.pages) ? status.data.pages : [];
        const matches = matchRoutes(manifest.filter((entry) => entry.path && entry.pageKey)
            .map((entry) => ({ path: entry.path, handle: entry })), pathname);
        const matched = matches?.at(-1);
        if (!matched) return null;
        const entry = matched.route.handle;
        const registered = registration?.routeKey === routeKey
            && registration.context.pageKey === entry.pageKey ? registration.context : null;
        const live = entry.mode === 'live';
        const routeParams = matched.params || {};
        return {
            ...entry,
            title: registered?.title || entry.title,
            description: registered?.description || '',
            filters: registered?.filters || (Object.keys(routeParams).length ? { routeParams } : {}),
            questions: registered?.suggestions || entry.questions || [],
            ready: !live || Boolean(registered?.filters?.month),
        };
    }, [status.data, pathname, routeKey, registration]);

    const scopeKey = stableAiValue({ actorKey, routeKey, pageKey: page?.pageKey, filters: page?.filters });
    const contextRevision = useMemo(newRequestId, [scopeKey]);
    const scopeRef = useRef(scopeKey);
    scopeRef.current = scopeKey;
    const requests = useRef(new Map());
    const [storedWorkspace, setWorkspace] = useState(() => emptyWorkspace(scopeKey));
    // This render guard is deliberate: effects run too late to prevent one
    // frame of another user's/route's messages being visible.
    const workspace = storedWorkspace.key === scopeKey ? storedWorkspace : emptyWorkspace(scopeKey);
    const workspaceRef = useRef(workspace);
    workspaceRef.current = workspace;
    const contextRef = useRef(null);
    contextRef.current = { page, contextRevision, status: status.data };

    const cancelRequests = useCallback(() => {
        requests.current.forEach((request) => request.controller.abort());
        requests.current.clear();
    }, []);

    useLayoutEffect(() => {
        cancelRequests();
        setWorkspace(emptyWorkspace(scopeKey));
    }, [scopeKey, cancelRequests]);

    useLayoutEffect(() => { setOpen(false); }, [actorKey]);
    useEffect(() => () => cancelRequests(), [cancelRequests]);

    const commit = useCallback((key, update) => {
        if (scopeRef.current !== key) return;
        setWorkspace((current) => current.key === key ? { ...current, ...update } : current);
    }, []);
    const commitError = useCallback((key, error, operation, update = {}) => {
        const failure = friendlyError(error, operation);
        const clear = failure.kind === 'denied' || failure.kind === 'expired';
        if (clear) cancelRequests();
        commit(key, {
            ...update,
            ...(clear ? {
                conversation: null, messages: [], conversations: [], failedRequest: null,
                pagination: EMPTY_PAGINATION, historyLoaded: false, sending: false,
                loadingConversation: false, loadingHistory: false, deleting: false,
                accessDenied: failure.kind === 'denied', restoreStatus: failure.kind === 'denied' ? 'error' : 'ready',
            } : {}),
            error: failure,
        });
    }, [cancelRequests, commit]);
    const begin = useCallback((kind) => {
        requests.current.get(kind)?.controller.abort();
        const request = { key: scopeRef.current, controller: new AbortController() };
        requests.current.set(kind, request);
        return request;
    }, []);
    const currentRequest = useCallback((kind, request) => requests.current.get(kind) === request
        && scopeRef.current === request.key && !request.controller.signal.aborted, []);

    const loadHistory = useCallback(async (pageNumber = 1) => {
        const currentPage = contextRef.current.page;
        if (!currentPage?.ready || workspaceRef.current.accessDenied) return false;
        const request = begin('history');
        commit(request.key, { loadingHistory: true, error: null });
        try {
            const result = await aiApi.conversations(currentPage, pageNumber, request.controller.signal);
            if (!currentRequest('history', request)) return false;
            const conversations = (result.conversations || []).filter((chat) => !isExpired(chat));
            commit(request.key, {
                conversations, pagination: result.pagination || EMPTY_PAGINATION,
                historyLoaded: true, loadingHistory: false,
            });
            return { conversations, pagination: result.pagination || EMPTY_PAGINATION };
        } catch (error) {
            if (currentRequest('history', request) && !isCancelled(error)) {
                commitError(request.key, error, 'history', { loadingHistory: false, historyLoaded: true });
            }
            return false;
        } finally {
            if (requests.current.get('history') === request) requests.current.delete('history');
        }
    }, [begin, commit, commitError, currentRequest]);

    const loadConversation = useCallback(async (id) => {
        const currentPage = contextRef.current.page;
        if (!currentPage?.ready || workspaceRef.current.accessDenied || requests.current.has('send') || requests.current.has('delete')) return false;
        const request = begin('conversation');
        commit(request.key, { loadingConversation: true, conversation: null, messages: [], error: null, failedRequest: null, notice: '' });
        try {
            const result = await aiApi.conversation(id, currentPage, request.controller.signal);
            if (!currentRequest('conversation', request)) return false;
            if (isExpired(result.conversation)) {
                commit(request.key, { loadingConversation: false, notice: 'This chat has expired. Start a new chat.' });
                return false;
            }
            commit(request.key, { conversation: result.conversation, messages: result.messages || [], loadingConversation: false, restoreStatus: 'ready' });
            return true;
        } catch (error) {
            if (currentRequest('conversation', request) && !isCancelled(error)) {
                commitError(request.key, error, 'conversation', { loadingConversation: false });
            }
            return false;
        } finally {
            if (requests.current.get('conversation') === request) requests.current.delete('conversation');
        }
    }, [begin, commit, commitError, currentRequest]);

    const newChat = useCallback(() => {
        if (workspaceRef.current.accessDenied || requests.current.has('send') || requests.current.has('delete')) return false;
        for (const kind of ['conversation', 'restore', 'history']) {
            requests.current.get(kind)?.controller.abort();
            requests.current.delete(kind);
        }
        commit(scopeRef.current, {
            conversation: null, messages: [], error: null, failedRequest: null,
            loadingConversation: false, loadingHistory: false, restoreStatus: 'ready', notice: '',
        });
        return true;
    }, [commit]);

    const restoreLatest = useCallback(async () => {
        if (!contextRef.current.page?.ready || !contextRef.current.status?.available || workspaceRef.current.accessDenied
            || requests.current.has('send') || requests.current.has('restore')) return false;
        const request = begin('restore');
        commit(request.key, { restoreStatus: 'loading', error: null });
        try {
            const result = await loadHistory(1);
            if (!currentRequest('restore', request)) return false;
            if (!result) {
                commit(request.key, { restoreStatus: 'error' });
                return false;
            }
            const latest = result.conversations[0];
            if (latest && !(await loadConversation(latest.id))) {
                if (currentRequest('restore', request)) commit(request.key, { restoreStatus: 'error' });
                return false;
            }
            if (currentRequest('restore', request)) commit(request.key, { restoreStatus: 'ready' });
            return true;
        } finally {
            if (requests.current.get('restore') === request) requests.current.delete('restore');
        }
    }, [begin, commit, currentRequest, loadConversation, loadHistory]);

    useEffect(() => {
        if (open && workspace.restoreStatus === 'idle' && page?.ready && status.data?.available) {
            void restoreLatest();
        }
    }, [open, scopeKey, workspace.restoreStatus, page?.ready, status.data?.available, restoreLatest]);

    const sendMessage = useCallback(async (text, retry = false) => {
        const current = contextRef.current;
        const state = workspaceRef.current;
        const message = String(text || '').trim();
        if (!message || !current.page?.ready || !current.status?.available || state.accessDenied
            || state.restoreStatus !== 'ready'
            || requests.current.has('send') || requests.current.has('conversation') || requests.current.has('delete')) return false;
        if (state.conversation && isExpired(state.conversation)) {
            commit(scopeRef.current, { conversation: null, messages: [], notice: 'This chat has expired. Start a new chat.' });
            return false;
        }
        const failed = state.failedRequest;
        const payload = (retry || failed?.message === message) && failed ? failed : {
            pageKey: current.page.pageKey, filters: current.page.filters,
            contextRevision: current.contextRevision, message,
            ...(state.conversation?.id ? { conversationId: state.conversation.id } : {}),
            requestId: newRequestId(),
        };
        const request = begin('send');
        const previousMessages = state.messages.filter((entry) => !entry.pending);
        commit(request.key, {
            sending: true, error: null, failedRequest: null, notice: '',
            messages: [...previousMessages, { id: payload.requestId, role: 'user', content: payload.message, createdAt: new Date().toISOString(), pending: true }],
        });
        try {
            const result = await aiApi.chat(payload, request.controller.signal);
            if (!currentRequest('send', request)) return false;
            if (result.contextRevision !== payload.contextRevision) {
                commit(request.key, {
                    messages: previousMessages,
                    error: { kind: 'context', operation: 'send', retryable: false, message: 'The report context changed. Start a new chat for this view.' },
                });
                return false;
            }
            if (isExpired(result.conversation)) {
                commit(request.key, { sending: false, conversation: null, messages: [], notice: 'This chat has expired. Start a new chat.' });
                return false;
            }
            commit(request.key, {
                conversation: result.conversation, messages: result.messages || [], sending: false,
                error: null, failedRequest: null, historyLoaded: false,
            });
            return true;
        } catch (error) {
            if (currentRequest('send', request) && !isCancelled(error)) {
                commitError(request.key, error, 'send', { sending: false, failedRequest: payload });
            }
            return false;
        } finally {
            if (requests.current.get('send') === request) {
                requests.current.delete('send');
                commit(request.key, { sending: false });
            }
        }
    }, [begin, commit, commitError, currentRequest]);

    const deleteConversation = useCallback(async (id) => {
        const currentPage = contextRef.current.page;
        if (!currentPage?.ready || workspaceRef.current.accessDenied || requests.current.has('send') || requests.current.has('delete')) return false;
        const request = begin('delete');
        commit(request.key, { deleting: true, error: null });
        try {
            await aiApi.deleteConversation(id, currentPage, request.controller.signal);
            if (!currentRequest('delete', request)) return false;
            const state = workspaceRef.current;
            commit(request.key, {
                ...(state.conversation?.id === id ? { conversation: null, messages: [], failedRequest: null } : {}),
                conversations: state.conversations.filter((chat) => chat.id !== id),
                deleting: false, notice: 'Chat deleted.', historyLoaded: false,
            });
            void loadHistory(state.conversations.length === 1
                ? Math.max(1, Number(state.pagination.page) - 1) : state.pagination.page);
            return true;
        } catch (error) {
            if (currentRequest('delete', request) && !isCancelled(error)) {
                commitError(request.key, error, 'delete', { deleting: false });
            }
            return false;
        } finally {
            if (requests.current.get('delete') === request) requests.current.delete('delete');
        }
    }, [begin, commit, commitError, currentRequest, loadHistory]);

    // Expired content is removed even while the drawer is closed or the tab
    // was suspended. The server owns deletion; this only clears display memory.
    useEffect(() => {
        const sweep = () => {
            const state = workspaceRef.current;
            const expiredCurrent = state.conversation && isExpired(state.conversation);
            const retained = state.conversations.filter((chat) => !isExpired(chat));
            if (expiredCurrent || retained.length !== state.conversations.length) {
                if (expiredCurrent) cancelRequests();
                commit(scopeRef.current, {
                    conversations: retained,
                    ...(expiredCurrent ? {
                        conversation: null, messages: [], failedRequest: null, sending: false,
                        loadingConversation: false, loadingHistory: false, deleting: false,
                        notice: 'This chat has expired and was removed. Start a new chat.',
                        restoreStatus: 'ready',
                    } : {}),
                });
            }
        };
        const expiryTimes = [workspace.conversation, ...workspace.conversations]
            .filter(Boolean).map((chat) => Date.parse(chat.expiresAt)).filter(Number.isFinite);
        const nextExpiry = expiryTimes.length ? Math.min(...expiryTimes) : null;
        const timer = nextExpiry === null ? null : window.setTimeout(sweep, Math.max(0, nextExpiry - Date.now()));
        document.addEventListener('visibilitychange', sweep);
        window.addEventListener('focus', sweep);
        return () => {
            if (timer !== null) window.clearTimeout(timer);
            document.removeEventListener('visibilitychange', sweep);
            window.removeEventListener('focus', sweep);
        };
    }, [cancelRequests, commit, workspace.conversation, workspace.conversations]);

    const value = {
        open: open && Boolean(user), setOpen, page, scopeKey, contextRevision,
        eligible: Boolean(user) && user.role !== 'vendor',
        status, workspace, registerPage, loadStatus, loadHistory, loadConversation,
        newChat, sendMessage, deleteConversation, restoreLatest,
    };
    return <AiAssistantContext.Provider value={value}>{children}</AiAssistantContext.Provider>;
}

export const useAiAssistant = () => useContext(AiAssistantContext);
export default AiAssistantProvider;
