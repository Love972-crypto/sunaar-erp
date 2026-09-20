import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { trainingApi } from '../../api/training.js';
import { applyTrainingReceipt, createTrainingStartKey, decodeTrainingSession } from './trainingSessionProtocol.js';

const HEARTBEAT_INTERVAL_MS = 15_000;
const MAX_DELTA_SECONDS = 20;
const STALE_SESSION_MS = 60_000;

const safePosition = (value) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.round(parsed * 1000) / 1000;
};

const pulseEndReason = (response) => (
    response?.data?.endReason
    ?? response?.data?.end_reason
    ?? ''
);

const pulseStatus = (response) => (
    response?.data?.status
    ?? response?.data?.sessionStatus
    ?? response?.data?.session_status
    ?? ''
);

const pulseIsClosed = (response) => Boolean(
    response?.data?.endedAt
    ?? response?.data?.ended_at
    ?? pulseEndReason(response)
) || ['ended', 'timeout'].includes(pulseStatus(response));

const pageCanTrack = () => (
    typeof document !== 'undefined'
    && document.visibilityState === 'visible'
    && document.hasFocus()
);

/**
 * Records server-authoritative engagement sessions without deriving watch time
 * from the video's currentTime. Active seconds are accumulated from monotonic
 * wall-clock time only while the caller's activity condition and the page's
 * focus/visibility conditions are both true.
 */
export const useTrainingEngagement = ({
    resourceId,
    sessionKey = resourceId,
    ready = false,
    activityEligible = false,
    playbackPositionSeconds = 0,
}) => {
    const [pageIsTrackable, setPageIsTrackable] = useState(pageCanTrack);
    const [status, setStatus] = useState('idle');
    const [error, setError] = useState('');

    const mountedRef = useRef(true);
    const generationRef = useRef(0);
    const lifecycleResourceRef = useRef(null);
    const cleanupTimerRef = useRef(null);
    const resourceIdRef = useRef(resourceId);
    const readyRef = useRef(Boolean(ready));
    const positionRef = useRef(safePosition(playbackPositionSeconds));
    const activeRef = useRef(false);
    const activeStartedAtRef = useRef(null);
    const pendingMillisecondsRef = useRef(0);
    const sessionIdRef = useRef(null);
    const startKeyRef = useRef(null);
    const receiptRef = useRef(null);
    const submittedSecondsRef = useRef(new Map());
    const lastServerPulseAtRef = useRef(0);
    const nextSequenceRef = useRef(1);
    const startPromiseRef = useRef(null);
    const heartbeatPromiseRef = useRef(null);
    const heartbeatPayloadRef = useRef(null);
    const finishPromiseRef = useRef(null);
    const endPayloadRef = useRef(null);
    const pendingEndReasonRef = useRef('');
    const deferredKeepaliveReasonRef = useRef('');
    const keepaliveInFlightRef = useRef(false);

    resourceIdRef.current = resourceId;
    readyRef.current = Boolean(ready);
    positionRef.current = safePosition(playbackPositionSeconds);

    const updateState = useCallback((nextStatus, nextError = '') => {
        if (!mountedRef.current) return;
        setStatus(nextStatus);
        setError(nextError);
    }, []);

    const collectActiveMilliseconds = useCallback((continueTracking = activeRef.current) => {
        const now = performance.now();
        const startedAt = activeStartedAtRef.current;

        if (startedAt !== null) {
            pendingMillisecondsRef.current += Math.max(0, now - startedAt);
        }

        activeStartedAtRef.current = continueTracking ? now : null;
    }, []);

    const setPlaybackPositionNow = useCallback((value) => {
        positionRef.current = safePosition(value);
    }, []);

    const consumeReceipt = useCallback(receipt => {
        const applied = applyTrainingReceipt(receiptRef.current, receipt, pendingMillisecondsRef.current);
        receiptRef.current = applied.receipt;
        pendingMillisecondsRef.current = applied.pendingMilliseconds;
    }, []);

    const recordSubmission = useCallback((sessionId, payload) => {
        const key = `${sessionId}:${payload.sequence}`;
        submittedSecondsRef.current.set(key, Math.max(submittedSecondsRef.current.get(key) || 0, payload.activeSeconds));
        return () => submittedSecondsRef.current.get(key) ?? payload.activeSeconds;
    }, []);

    const resetCompletedSession = useCallback((sessionId) => {
        if (sessionIdRef.current !== sessionId) return false;
        sessionIdRef.current = null;
        startKeyRef.current = null;
        receiptRef.current = null;
        submittedSecondsRef.current.clear();
        lastServerPulseAtRef.current = 0;
        nextSequenceRef.current = 1;
        pendingMillisecondsRef.current = 0;
        activeStartedAtRef.current = null;
        activeRef.current = false;
        heartbeatPayloadRef.current = null;
        endPayloadRef.current = null;
        pendingEndReasonRef.current = '';
        deferredKeepaliveReasonRef.current = '';
        keepaliveInFlightRef.current = false;
        return true;
    }, []);

    const releaseClosedSession = useCallback((sessionId) => {
        if (sessionIdRef.current !== sessionId) return;
        sessionIdRef.current = null;
        startKeyRef.current = null;
        receiptRef.current = null;
        submittedSecondsRef.current.clear();
        lastServerPulseAtRef.current = 0;
        nextSequenceRef.current = 1;
        heartbeatPayloadRef.current = null;
        endPayloadRef.current = null;
        keepaliveInFlightRef.current = false;
    }, []);

    const endSessionKeepalive = useCallback((reason = 'page_hidden') => {
        collectActiveMilliseconds(false);
        activeRef.current = false;
        const finalReason = pendingEndReasonRef.current || reason;

        const sessionId = sessionIdRef.current;
        const requestedGeneration = generationRef.current;
        const requestedResource = resourceIdRef.current;
        if (!sessionId) {
            if (startPromiseRef.current) deferredKeepaliveReasonRef.current = finalReason;
            return Promise.resolve(false);
        }
        if (keepaliveInFlightRef.current) return Promise.resolve(false);

        const outstandingHeartbeat = heartbeatPayloadRef.current;
        const sequence = outstandingHeartbeat
            ? outstandingHeartbeat.sequence
            : nextSequenceRef.current;
        const payload = {
            sequence,
            activeSeconds: Math.min(
                MAX_DELTA_SECONDS,
                Math.floor(pendingMillisecondsRef.current / 1000),
            ),
            playbackPositionSeconds: positionRef.current,
            endReason: finalReason,
        };

        keepaliveInFlightRef.current = true;
        pendingEndReasonRef.current = finalReason;

        const submittedBound = recordSubmission(sessionId, payload);
        return trainingApi.endSessionKeepalive(sessionId, payload)
            .then((response) => {
                if (requestedGeneration !== generationRef.current || sessionIdRef.current !== sessionId) return false;
                const receipt = decodeTrainingSession(response, { resourceId: requestedResource, sessionId, sequence, submittedSeconds: submittedBound(), ending: true });
                consumeReceipt(receipt);
                if (resetCompletedSession(sessionId)) updateState('ended');
                return true;
            })
            .catch(() => {
                if (requestedGeneration === generationRef.current && sessionIdRef.current === sessionId) {
                    keepaliveInFlightRef.current = false;
                    updateState('error', 'Viewing activity could not be closed. Keep this page open while it retries.');
                }
                return false;
            });
    }, [collectActiveMilliseconds, consumeReceipt, recordSubmission, resetCompletedSession, updateState]);

    const ensureSession = useCallback(() => {
        if (!readyRef.current || !resourceIdRef.current) return Promise.resolve(null);
        if (sessionIdRef.current) return Promise.resolve(sessionIdRef.current);
        if (startPromiseRef.current) return startPromiseRef.current;

        const requestedResourceId = resourceIdRef.current;
        const requestedGeneration = generationRef.current;
        const requestedStartKey = startKeyRef.current || createTrainingStartKey();
        startKeyRef.current = requestedStartKey;
        updateState('starting');

        const startPromise = trainingApi.startSession(requestedResourceId, requestedStartKey)
            .then((response) => {
                const receipt = decodeTrainingSession(response, { resourceId: requestedResourceId, startKey: requestedStartKey });
                const sessionId = receipt.sessionId;

                if (requestedGeneration !== generationRef.current || !mountedRef.current) {
                    void trainingApi.endSessionKeepalive(sessionId, {
                        sequence: 1,
                        activeSeconds: 0,
                        playbackPositionSeconds: 0,
                        endReason: 'navigation',
                    }).catch(() => {});
                    return null;
                }

                if (receipt.status !== 'open') {
                    startKeyRef.current = null;
                    updateState('ended');
                    return null;
                }

                sessionIdRef.current = sessionId;
                receiptRef.current = null;
                lastServerPulseAtRef.current = performance.now();
                nextSequenceRef.current = receipt.lastSequence + 1;
                heartbeatPayloadRef.current = null;
                endPayloadRef.current = null;
                updateState('tracking');

                const deferredReason = deferredKeepaliveReasonRef.current;
                if (deferredReason) {
                    void endSessionKeepalive(deferredReason);
                }
                return sessionId;
            })
            .catch(() => {
                if (requestedGeneration === generationRef.current && mountedRef.current) {
                    updateState(
                        'error',
                        'Viewing activity could not be recorded. Check your connection and try again.',
                    );
                }
                return null;
            })
            .finally(() => {
                if (startPromiseRef.current === startPromise) {
                    startPromiseRef.current = null;
                }
            });

        startPromiseRef.current = startPromise;
        return startPromise;
    }, [endSessionKeepalive, updateState]);

    const flushHeartbeat = useCallback(async ({
        includeZero = true,
        allowWhileFinishing = false,
    } = {}) => {
        const requestedGeneration = generationRef.current;
        const ownsLifecycle = () => mountedRef.current && requestedGeneration === generationRef.current;
        if (!ownsLifecycle()) return false;
        if (keepaliveInFlightRef.current) return false;
        if (finishPromiseRef.current && !allowWhileFinishing) return false;
        if (heartbeatPromiseRef.current) return heartbeatPromiseRef.current;

        const sessionId = await ensureSession();
        if (!ownsLifecycle() || !sessionId || sessionId !== sessionIdRef.current) return false;
        // Another caller can finish awaiting the same start before this one.
        // Coalesce before creating a payload or issuing any session work.
        if (heartbeatPromiseRef.current) return heartbeatPromiseRef.current;
        if (keepaliveInFlightRef.current || (finishPromiseRef.current && !allowWhileFinishing)) return false;

        collectActiveMilliseconds(activeRef.current);

        if (!heartbeatPayloadRef.current) {
            const activeSeconds = Math.min(
                MAX_DELTA_SECONDS,
                Math.floor(pendingMillisecondsRef.current / 1000),
            );
            if (!includeZero && activeSeconds === 0) return true;

            heartbeatPayloadRef.current = {
                sequence: nextSequenceRef.current,
                activeSeconds,
                playbackPositionSeconds: positionRef.current,
            };
        }

        const payload = heartbeatPayloadRef.current;
        const submittedBound = recordSubmission(sessionId, payload);
        const request = trainingApi.heartbeatSession(sessionId, payload)
            .then((response) => {
                if (!ownsLifecycle() || sessionIdRef.current !== sessionId) return false;
                const receipt = decodeTrainingSession(response, { resourceId: resourceIdRef.current, sessionId, sequence: payload.sequence, submittedSeconds: submittedBound() });
                consumeReceipt(receipt);

                if (pulseIsClosed(response)) {
                    releaseClosedSession(sessionId);
                    updateState('ended');
                    return 'closed';
                }

                nextSequenceRef.current = Math.max(payload.sequence, receipt.lastSequence) + 1;
                lastServerPulseAtRef.current = performance.now();
                heartbeatPayloadRef.current = null;
                updateState('tracking');
                return true;
            })
            .catch(() => {
                if (!ownsLifecycle() || sessionIdRef.current !== sessionId) return false;
                updateState(
                    'error',
                    'Viewing activity is waiting to sync. Keep this page open and check your connection.',
                );
                return false;
            })
            .finally(() => {
                if (heartbeatPromiseRef.current === request) {
                    heartbeatPromiseRef.current = null;
                }
            });

        heartbeatPromiseRef.current = request;
        const outcome = await request;
        if (!ownsLifecycle()) return false;
        if (outcome !== 'closed') return outcome;

        const hasRecordableDelta = pendingMillisecondsRef.current >= 1000;
        if (!activeRef.current && !hasRecordableDelta && !pendingEndReasonRef.current) {
            return true;
        }

        const restartedSessionId = await ensureSession();
        if (!ownsLifecycle() || !restartedSessionId) return false;
        return flushHeartbeat({ includeZero, allowWhileFinishing });
    }, [collectActiveMilliseconds, consumeReceipt, ensureSession, recordSubmission, releaseClosedSession, updateState]);

    const endSession = useCallback(async (reason = 'closed') => {
        const requestedGeneration = generationRef.current;
        const ownsLifecycle = () => mountedRef.current && requestedGeneration === generationRef.current;
        if (!ownsLifecycle()) return false;
        collectActiveMilliseconds(false);
        activeRef.current = false;
        pendingEndReasonRef.current = reason;

        if (finishPromiseRef.current) return finishPromiseRef.current;

        let activeSessionId = await ensureSession();
        if (!ownsLifecycle()) return false;
        if (finishPromiseRef.current) return finishPromiseRef.current;
        if (keepaliveInFlightRef.current) return false;
        if (!activeSessionId || activeSessionId !== sessionIdRef.current) {
            pendingEndReasonRef.current = '';
            return false;
        }

        const finishRequest = (async () => {
            if (heartbeatPromiseRef.current) {
                const heartbeatSucceeded = await heartbeatPromiseRef.current;
                if (!ownsLifecycle()) return false;
                if (!heartbeatSucceeded) {
                    const retrySucceeded = await flushHeartbeat({
                        includeZero: true,
                        allowWhileFinishing: true,
                    });
                    if (!ownsLifecycle() || !retrySucceeded) return false;
                }
            } else if (heartbeatPayloadRef.current) {
                const retrySucceeded = await flushHeartbeat({
                    includeZero: true,
                    allowWhileFinishing: true,
                });
                if (!ownsLifecycle() || !retrySucceeded) return false;
            }

            while (Math.floor(pendingMillisecondsRef.current / 1000) > MAX_DELTA_SECONDS) {
                const pendingBeforeFlush = pendingMillisecondsRef.current;
                const chunkSucceeded = await flushHeartbeat({
                    includeZero: false,
                    allowWhileFinishing: true,
                });
                if (!ownsLifecycle() || !chunkSucceeded) return false;
                if (pendingMillisecondsRef.current >= pendingBeforeFlush) break;
            }

            activeSessionId = sessionIdRef.current || activeSessionId;

            for (let attempt = 0; attempt < 2; attempt += 1) {
                if (!endPayloadRef.current) {
                    endPayloadRef.current = {
                        sequence: nextSequenceRef.current,
                        activeSeconds: Math.min(
                            MAX_DELTA_SECONDS,
                            Math.floor(pendingMillisecondsRef.current / 1000),
                        ),
                        playbackPositionSeconds: positionRef.current,
                        endReason: reason,
                    };
                }

                const payload = endPayloadRef.current;
                const submittedBound = recordSubmission(activeSessionId, payload);
                try {
                    const response = await trainingApi.endSession(activeSessionId, payload);
                    if (!ownsLifecycle()) return false;
                    const receipt = decodeTrainingSession(response, { resourceId: resourceIdRef.current, sessionId: activeSessionId, sequence: payload.sequence, submittedSeconds: submittedBound() });
                    consumeReceipt(receipt);
                    const returnedReason = pulseEndReason(response);

                    if (!pulseIsClosed(response)) {
                        endPayloadRef.current = null;
                        nextSequenceRef.current = Math.max(
                            nextSequenceRef.current,
                            payload.sequence + 1, receipt.lastSequence + 1,
                        );
                        continue;
                    }

                    if (returnedReason && returnedReason !== payload.endReason && attempt === 0) {
                        releaseClosedSession(activeSessionId);
                        if (pendingMillisecondsRef.current < 1000) {
                            pendingEndReasonRef.current = '';
                            updateState('ended');
                            return true;
                        }
                        activeSessionId = await ensureSession();
                        if (!ownsLifecycle() || !activeSessionId) return false;
                        continue;
                    }

                    if (resetCompletedSession(activeSessionId)) updateState('ended');
                    return true;
                } catch {
                    if (!ownsLifecycle()) return false;
                    updateState(
                        'error',
                        'Viewing activity could not be closed. Keep this page open while it retries.',
                    );
                    return false;
                }
            }

            return false;
        })();

        finishPromiseRef.current = finishRequest;
        const succeeded = await finishRequest;
        if (finishPromiseRef.current === finishRequest) finishPromiseRef.current = null;
        return succeeded;
    }, [
        collectActiveMilliseconds,
        consumeReceipt,
        ensureSession,
        flushHeartbeat,
        recordSubmission,
        releaseClosedSession,
        resetCompletedSession,
        updateState,
    ]);

    useEffect(() => {
        const previousResource = lifecycleResourceRef.current;
        const isStrictModeRemount = (
            previousResource === sessionKey
            && cleanupTimerRef.current !== null
        );

        if (cleanupTimerRef.current !== null) {
            window.clearTimeout(cleanupTimerRef.current);
            cleanupTimerRef.current = null;
        }

        mountedRef.current = true;

        if (!isStrictModeRemount) {
            if (previousResource && previousResource !== sessionKey) {
                void endSessionKeepalive('navigation');
            }

            generationRef.current += 1;
            sessionIdRef.current = null;
            startKeyRef.current = null;
            receiptRef.current = null;
            submittedSecondsRef.current.clear();
            lastServerPulseAtRef.current = 0;
            nextSequenceRef.current = 1;
            pendingMillisecondsRef.current = 0;
            activeStartedAtRef.current = null;
            activeRef.current = false;
            startPromiseRef.current = null;
            heartbeatPromiseRef.current = null;
            heartbeatPayloadRef.current = null;
            finishPromiseRef.current = null;
            endPayloadRef.current = null;
            pendingEndReasonRef.current = '';
            deferredKeepaliveReasonRef.current = '';
            keepaliveInFlightRef.current = false;
            lifecycleResourceRef.current = sessionKey;
            updateState('idle');
        }

        return () => {
            mountedRef.current = false;
            cleanupTimerRef.current = window.setTimeout(() => {
                cleanupTimerRef.current = null;
                if (!mountedRef.current) void endSessionKeepalive('navigation');
            }, 0);
        };
    }, [endSessionKeepalive, sessionKey, updateState]);

    useEffect(() => {
        const syncPageState = () => setPageIsTrackable(pageCanTrack());
        const handlePageHide = () => {
            setPageIsTrackable(false);
            void endSessionKeepalive('page_hidden');
        };
        const handlePageShow = () => {
            syncPageState();
            if (readyRef.current) void ensureSession();
        };

        document.addEventListener('visibilitychange', syncPageState);
        window.addEventListener('focus', syncPageState);
        window.addEventListener('blur', syncPageState);
        window.addEventListener('pagehide', handlePageHide);
        window.addEventListener('pageshow', handlePageShow);

        return () => {
            document.removeEventListener('visibilitychange', syncPageState);
            window.removeEventListener('focus', syncPageState);
            window.removeEventListener('blur', syncPageState);
            window.removeEventListener('pagehide', handlePageHide);
            window.removeEventListener('pageshow', handlePageShow);
        };
    }, [endSessionKeepalive, ensureSession]);

    useEffect(() => {
        if (!ready) return;
        void ensureSession();
    }, [ensureSession, ready, sessionKey]);

    const shouldAccumulate = Boolean(
        ready
        && activityEligible
        && pageIsTrackable
        && !pendingEndReasonRef.current
        && !keepaliveInFlightRef.current
    );

    useEffect(() => {
        if (activeRef.current === shouldAccumulate) {
            if (shouldAccumulate) void ensureSession();
            return;
        }

        if (
            shouldAccumulate
            && sessionIdRef.current
            && lastServerPulseAtRef.current
            && performance.now() - lastServerPulseAtRef.current >= STALE_SESSION_MS
        ) {
            releaseClosedSession(sessionIdRef.current);
            updateState('ended');
        }

        collectActiveMilliseconds(shouldAccumulate);
        activeRef.current = shouldAccumulate;

        if (shouldAccumulate) {
            void ensureSession();
        } else if (ready) {
            void flushHeartbeat({ includeZero: true });
        }
    }, [
        collectActiveMilliseconds,
        ensureSession,
        flushHeartbeat,
        ready,
        releaseClosedSession,
        shouldAccumulate,
        updateState,
    ]);

    useEffect(() => {
        if (!ready) return undefined;

        const timer = window.setInterval(() => {
            if (pendingEndReasonRef.current) {
                void endSession(pendingEndReasonRef.current);
                return;
            }

            const hasUnsentDelta = (
                heartbeatPayloadRef.current !== null
                || pendingMillisecondsRef.current >= 1000
            );
            if (activeRef.current || hasUnsentDelta) {
                void flushHeartbeat({ includeZero: true });
            }
        }, HEARTBEAT_INTERVAL_MS);

        return () => window.clearInterval(timer);
    }, [endSession, flushHeartbeat, ready, sessionKey]);

    return useMemo(() => ({
        status,
        error,
        flush: flushHeartbeat,
        end: endSession,
        setPosition: setPlaybackPositionNow,
    }), [endSession, error, flushHeartbeat, setPlaybackPositionNow, status]);
};

export default useTrainingEngagement;
