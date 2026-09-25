import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { api } from '../../api/client.js';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';

import { carriedFromEarlierDay, openCustomerLine, stripPlace } from './walkingSentence.js';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner } from '../../anvatrix/Data.jsx';



const FloorNoticeContext = createContext({
    mine: null, badge: 0, status: 'loading', error: '', reload: () => {}, dropClosedVisit: () => {},
});

export const useFloorNotice = () => useContext(FloorNoticeContext);

const waited = (openedAt) => {
    if (!openedAt) return 'waiting';
    const withDay = carriedFromEarlierDay(openedAt);
    const since = new Date(openedAt).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        ...(withDay ? { day: 'numeric', month: 'short' } : {}),
        hour: 'numeric',
        minute: '2-digit',
    });
    return `waiting since ${since}`;
};

export const mineNotices = (mine) => {
    if (!mine) return [];
    const lines = [];
    if (mine.yours) {
        const since = carriedFromEarlierDay(mine.yours.openedAt)
            ? ` Open since ${new Date(mine.yours.openedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.`
            : '';
        lines.push(`This customer is yours. Token ${mine.yours.token}.${since}`);
    }
    if (mine.nextTurn) {
        const place = mine.nextTurn.elsewhere ? ', at another showroom' : '';
        lines.push(`Next turn is yours. Token ${mine.nextTurn.token}, ${waited(mine.nextTurn.openedAt)}${place}.`);
    }
    if (mine.gateNext) lines.push(`Next walking is yours. Token ${mine.gateNext.token}, ${waited(mine.gateNext.openedAt)}.`);
    for (const line of mine.missed || []) {
        lines.push(`Asked for you, customer did not wait. Token ${line.token} is with ${line.assignedName}.`);
    }
    return lines;
};

export const FloorNoticeProvider = ({ children }) => {
    const { user } = useAuth();
    const { pathname } = useLocation();
    const [mine, setMine] = useState(null);
    const [status, setStatus] = useState('loading');
    const [error, setError] = useState('');
    const mineRef = useRef(null);
    const loadTicket = useRef(0);
    mineRef.current = mine;
    const reload = useCallback(async () => {
        if (user?.role !== 'user') {
            loadTicket.current += 1;
            setMine(null);
            setError('');
            setStatus('ready');
            return true;
        }
        const ticket = ++loadTicket.current;
        try {
            const { data } = await api.get('/floor/me');
            if (ticket !== loadTicket.current) return 'stale';
            setMine(data);
            setError('');
            setStatus('ready');
            return true;
        } catch (err) {
            if (ticket !== loadTicket.current) return 'stale';
            setError(err?.response?.data?.message || 'The floor could not be loaded. Try again.');
            if (!mineRef.current?.branchId) setStatus('error');
            return false;
        }
    }, [user?.role]);

    const dropClosedVisit = useCallback((visitId) => {
        setMine((current) => {
            if (!current || current.openVisit?.id !== visitId) return current;
            return {
                ...current,
                inVisit: false,
                yours: null,
                openVisit: null,
                askedHand: null,
            };
        });
    }, []);

    useEffect(() => { reload(); }, [reload, pathname]);

    const onTurn = useCallback((event) => {
        if (user?.role !== 'user') return;
        if (Number(event?.payload?.employee_id) !== Number(user?.sub ?? user?.id)) return;
        reload();
    }, [reload, user?.id, user?.role, user?.sub]);

    const onBoard = useCallback((event) => {
        if (user?.role !== 'user') return;
        if (mine?.branchId && Number(event?.payload?.branch_id) !== Number(mine.branchId)) return;
        reload();
    }, [mine?.branchId, reload, user?.role]);

    useRealTimeEvents('floor.turn', onTurn);
    useRealTimeEvents('floor.board', onBoard);

    const badge = mineNotices(mine).length;
    const value = useMemo(
        () => ({ mine, badge, status, error, reload, dropClosedVisit }),
        [mine, badge, status, error, reload, dropClosedVisit],
    );
    return <FloorNoticeContext.Provider value={value}>{children}</FloorNoticeContext.Provider>;
};

const retry = (reload) => (
    <Button label="Try again" variant="secondary" size="sm" onClick={reload} />
);

/** Shell strip for the RSO walking notice — Anvatrix Banner; same copy and reload. */
export const FloorStrip = () => {
    const { user } = useAuth();
    const { pathname } = useLocation();
    const { mine, status, error, reload } = useFloorNotice();
    if (user?.role !== 'user') return null;
    /* My customer carries the same place, notices and retry in its own card. */
    if (pathname === '/floor/mine') return null;

    /* Shell-to-page gap: Banner has no margin; floor-strip chrome is gone. */
    const shellGap = { marginBottom: 'var(--space-4)' };

    if (!mine?.branchId) {
        if (status === 'loading') {
            return (
                <div className="floor-strip" aria-live="polite" style={shellGap}>
                    <Banner title="Walking" body="Loading the floor." />
                </div>
            );
        }
        if (status === 'error') {
            return (
                <div className="floor-strip" aria-live="polite" style={shellGap}>
                    <Banner
                        tone="danger"
                        title="Walking"
                        body={error || 'The floor could not be loaded. Try again.'}
                        action={retry(reload)}
                    />
                </div>
            );
        }
        if (status === 'ready' && mine && mine.branchId == null) {
            return (
                <div className="floor-strip" aria-live="polite" style={shellGap}>
                    <Banner title="Walking" body={openCustomerLine(mine, status)} />
                </div>
            );
        }
        return null;
    }

    const notices = mineNotices(mine);
    const place = stripPlace(mine);
    const walkingLine = `${place}You have received ${mine.walkingCount} ${mine.walkingCount === 1 ? 'walking' : 'walkings'} today.`;
    const body = (
        <>
            <p style={{ margin: 0 }}>{walkingLine}</p>
            {notices.map((line) => (
                <p key={line} style={{ margin: 'var(--space-1) 0 0' }}>{line}</p>
            ))}
            {error ? <p style={{ margin: 'var(--space-1) 0 0' }}>{error}</p> : null}
        </>
    );

    return (
        <div className="floor-strip" aria-live="polite" style={shellGap}>
            <Banner
                title="Walking"
                tone={error ? 'danger' : 'info'}
                body={body}
                action={error ? retry(reload) : undefined}
            />
        </div>
    );
};
