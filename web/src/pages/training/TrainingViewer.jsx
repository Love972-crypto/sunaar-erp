import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { trainingApi } from '../../api/training.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { PageHeader, Surface } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, SkeletonRows } from '../../anvatrix/Data.jsx';
import { formatDuration, friendlyError, typeLabel } from './trainingPageUtils.js';
import { trainingManagementActorKey } from './trainingManageModel.js';
import {
    decodeTrainingViewerCaptions,
    decodeTrainingViewerResource,
    decodeTrainingViewerTicket,
    trainingViewerResourceId,
    trainingViewerReturnTo,
} from './trainingViewerModel.js';
import TrainingPdfViewer from './TrainingPdfViewer.jsx';
import { useTrainingEngagement } from './useTrainingEngagement.js';

const metricLabel = (type) => (type === 'video' ? 'Active Watch Time' : 'Active View Time');

const sessionLabel = (status) => ({
    starting: 'Starting',
    tracking: 'Recording',
    error: 'Sync pending',
    ended: 'Ended',
}[status] || 'Ready');

const contentLabel = (type) => {
    if (type === 'video') return 'Video';
    if (type === 'pdf') return 'PDF';
    return 'Document';
};

export default function TrainingViewer() {
    const { resourceId } = useParams();
    const { user } = useAuth();
    const actorKey = trainingManagementActorKey(user);
    return <TrainingResourceViewer key={`${actorKey}:${resourceId}`} resourceId={resourceId} />;
}

function TrainingResourceViewer({ resourceId }) {
    const navigate = useNavigate();
    const location = useLocation();
    const requestPending = useRef(true);
    const [resource, setResource] = useState(null);
    const [mediaUrl, setMediaUrl] = useState('');
    /* Optional caption track from the same media ticket (owner OQ-18:
       captions are optional). null = no caption file for this video. */
    const [captions, setCaptions] = useState(null);
    const [documentSource, setDocumentSource] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [reloadKey, setReloadKey] = useState(0);
    const [viewerReady, setViewerReady] = useState(false);
    const [videoIsActive, setVideoIsActive] = useState(false);
    const [documentIsVisible, setDocumentIsVisible] = useState(false);
    const [playbackPosition, setPlaybackPosition] = useState(0);
    const [engagementRevision, setEngagementRevision] = useState(0);
    const [videoState, setVideoState] = useState('loading');

    useEffect(() => {
        const controller = new AbortController();
        requestPending.current = true;
        setLoading(true);
        setLoadError('');
        setResource(null);
        setMediaUrl('');
        setCaptions(null);
        setDocumentSource(null);
        setViewerReady(false);
        setVideoIsActive(false);
        setDocumentIsVisible(false);
        setPlaybackPosition(0);
        setEngagementRevision(0);
        setVideoState('loading');

        const load = async () => {
            try {
                if (!trainingViewerResourceId(resourceId)) throw new Error('Invalid training resource.');
                const resourceResponse = await trainingApi.getResource(resourceId, controller.signal);
                if (controller.signal.aborted) return;
                const nextResource = decodeTrainingViewerResource(resourceResponse.data, resourceId);
                if (!controller.signal.aborted) setResource(nextResource);

                if (nextResource.type === 'video') {
                    const ticketResponse = await trainingApi.createMediaTicket(
                        resourceId,
                        controller.signal,
                    );
                    if (controller.signal.aborted) return;
                    const documentUrl = trainingApi.getDocumentSource(resourceId).url;
                    const nextMediaUrl = decodeTrainingViewerTicket(ticketResponse?.data,
                        documentUrl, window.location.href);
                    /* Never throws: a missing or unusable caption URL just
                       leaves the video without a track. */
                    const nextCaptions = decodeTrainingViewerCaptions(ticketResponse?.data,
                        documentUrl, window.location.href);
                    if (!controller.signal.aborted) {
                        setCaptions(nextCaptions);
                        setMediaUrl(nextMediaUrl);
                    }
                } else {
                    const nextDocumentSource = trainingApi.getDocumentSource(resourceId);
                    if (!nextDocumentSource?.url) {
                        throw new Error('A document link was not returned.');
                    }
                    if (!controller.signal.aborted) setDocumentSource(nextDocumentSource);
                }
            } catch (requestError) {
                if (requestError?.name === 'CanceledError' || requestError?.code === 'ERR_CANCELED') return;
                if (!controller.signal.aborted) {
                    setLoadError(friendlyError(
                        requestError,
                        'Could not load this training resource. Try again.',
                        { context: 'viewer' },
                    ));
                }
            } finally {
                if (!controller.signal.aborted) {
                    requestPending.current = false;
                    setLoading(false);
                }
            }
        };

        void load();
        return () => controller.abort();
    }, [reloadKey, resourceId]);

    const engagement = useTrainingEngagement({
        resourceId,
        sessionKey: `${resourceId}:${reloadKey}:${engagementRevision}`,
        ready: Boolean(resource),
        activityEligible: viewerReady && (
            resource?.type === 'video' ? videoIsActive : documentIsVisible
        ),
        playbackPositionSeconds: resource?.type === 'video' ? playbackPosition : 0,
    });

    useEffect(() => {
        if (!loading && loadError && resource) {
            setViewerReady(false);
            setVideoIsActive(false);
            void engagement.end('media_error');
        }
    }, [engagement.end, loadError, loading, resource]);

    const updatePlaybackPosition = useCallback((event) => {
        const position = Number(event.currentTarget.currentTime) || 0;
        engagement.setPosition(position);
        setPlaybackPosition(position);
    }, [engagement]);

    const suspendVideoTracking = useCallback((event) => {
        setVideoIsActive(false);
        updatePlaybackPosition(event);
        void engagement.flush({ includeZero: true });
    }, [engagement, updatePlaybackPosition]);

    const handleVideoEnded = useCallback((event) => {
        setVideoIsActive(false);
        updatePlaybackPosition(event);
        void engagement.end('completed');
    }, [engagement, updatePlaybackPosition]);

    const handleVideoError = useCallback(() => {
        setVideoState('error');
        setViewerReady(false);
        setVideoIsActive(false);
        setLoadError('Could not play this video. Try again; if it still fails, ask an administrator to check its Drive sharing.');
        void engagement.end('media_error');
    }, [engagement]);

    const handleVideoSeeked = useCallback((event) => {
        updatePlaybackPosition(event);
        const video = event.currentTarget;
        if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) setVideoState('ready');
        if (
            !video.paused
            && !video.ended
            && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
        ) {
            setVideoIsActive(true);
        }
    }, [updatePlaybackPosition]);

    const handleDocumentRetry = useCallback(() => {
        setViewerReady(false);
        setDocumentIsVisible(false);
        setEngagementRevision((value) => value + 1);
    }, []);

    const retry = () => {
        if (requestPending.current) return;
        requestPending.current = true;
        setLoading(true);
        setResource(null);
        setMediaUrl('');
        setCaptions(null);
        setDocumentSource(null);
        setLoadError('');
        setViewerReady(false);
        setVideoIsActive(false);
        setDocumentIsVisible(false);
        setPlaybackPosition(0);
        setEngagementRevision(0);
        setVideoState('loading');
        setReloadKey((value) => value + 1);
    };

    const trackingCopy = resource?.type === 'video'
        ? 'Active watch time is recorded only while this video is playing and this window is active.'
        : 'Active view time is recorded while this document is visible and this window is active. This does not verify that every page was read.';

    const durationValue = !resource
        ? 'Unavailable'
        : resource.type !== 'video'
            ? 'Not applicable'
            : resource.durationSeconds === null
                ? 'Not set'
                : formatDuration(resource.durationSeconds);

    return (
        <Surface themeControl={false} className="ax-training-viewer">
            <PageHeader
                title={resource?.title || 'Training Resource'}
                subtitle={resource?.description || 'Open the approved training material in this tracked viewer.'}
                primary={(
                    <Button
                        label={loading ? 'Reloading…' : 'Reload resource'}
                        variant="ghost"
                        disabled={loading}
                        onClick={retry}
                    />
                )}
                secondary={(
                    <Button
                        label="Back to resources"
                        variant="ghost"
                        onClick={() => navigate(trainingViewerReturnTo(location.state?.trainingReturnTo))}
                    />
                )}
            />

            <div className="ax-training-viewer__content">
                <section className="ax-training-viewer__meta" aria-label="Resource details">
                    <div className="ax-training-viewer__fact">
                        <span>TYPE</span>
                        <strong>{resource ? typeLabel(resource.type) : loading ? 'Loading' : 'Unavailable'}</strong>
                    </div>
                    <div className="ax-training-viewer__fact">
                        <span>TOPIC</span>
                        <strong title={resource?.topic}>
                            {resource ? resource.topic || 'Not set' : loading ? 'Loading' : 'Unavailable'}
                        </strong>
                    </div>
                    <div className="ax-training-viewer__fact">
                        <span>TRACKING METRIC</span>
                        <strong>{resource ? metricLabel(resource.type) : 'Awaiting resource'}</strong>
                    </div>
                    <div className="ax-training-viewer__fact">
                        <span>DURATION</span>
                        <strong>{durationValue}</strong>
                    </div>
                </section>

                <Banner
                    tone="info"
                    title="Viewing activity"
                    body={(
                        <>
                            {resource ? trackingCopy : 'Activity can be recorded after the resource is available. Keep this window active while viewing.'}
                            {engagement.error ? <span role="alert"> {engagement.error}</span> : null}
                        </>
                    )}
                />

                <section
                    className={`ax-training-viewer__stage ax-training-viewer__stage--${resource?.type === 'video' && !loadError ? 'video' : 'document'}`}
                    aria-label={`${resource?.title || 'Training resource'} viewer`}
                >
                    {loading ? (
                        <div className="ax-training-viewer__skeleton" aria-hidden="true">
                            <SkeletonRows count={4} />
                        </div>
                    ) : loadError || !resource ? (
                        <div className="ax-training-viewer__error" role="alert">
                            <Banner
                                tone="danger"
                                title="Could not load resource"
                                body={loadError || 'We could not find this training resource.'}
                                action={<Button label="Try again" variant="ghost" onClick={retry} />}
                            />
                        </div>
                    ) : resource.type === 'video' ? (
                        <>
                            <video
                                className="ax-training-viewer__video"
                                src={mediaUrl}
                                controls
                                controlsList="nodownload"
                                preload="metadata"
                                playsInline
                                crossOrigin={captions?.crossOrigin ? 'anonymous' : undefined}
                                onCanPlay={() => { setViewerReady(true); setVideoState('ready'); }}
                                onPlaying={() => { setVideoIsActive(true); setVideoState('ready'); }}
                                onPause={suspendVideoTracking}
                                onWaiting={(event) => { setVideoState('buffering'); suspendVideoTracking(event); }}
                                onSeeking={(event) => { setVideoState('buffering'); suspendVideoTracking(event); }}
                                onSeeked={handleVideoSeeked}
                                onStalled={(event) => { setVideoState('buffering'); suspendVideoTracking(event); }}
                                onTimeUpdate={updatePlaybackPosition}
                                onEnded={handleVideoEnded}
                                onError={handleVideoError}
                            >
                                {captions ? (
                                    <track
                                        kind="captions"
                                        src={captions.url}
                                        srcLang={captions.srclang}
                                        label={captions.label}
                                        default
                                    />
                                ) : null}
                                Your browser does not support the video player.
                            </video>
                            {(videoState === 'loading' || videoState === 'buffering') ? (
                                <div className="ax-training-viewer__video-status" role="status">
                                    {videoState === 'loading' ? 'Loading video' : 'Buffering video'}
                                </div>
                            ) : null}
                        </>
                    ) : (
                        <TrainingPdfViewer
                            source={documentSource}
                            title={resource.title}
                            onReady={() => setViewerReady(true)}
                            onError={() => {
                                setViewerReady(false);
                                setDocumentIsVisible(false);
                                void engagement.end('media_error');
                            }}
                            onRetry={handleDocumentRetry}
                            onVisibilityChange={setDocumentIsVisible}
                        />
                    )}
                </section>

                {/* Captions are optional (owner OQ-18). With a caption
                    file the player carries a default track and the note
                    points at the CC control; without one the note says
                    so instead of leaving the CC control silently absent. */}
                {resource?.type === 'video' && !loadError ? (
                    <Banner
                        tone="info"
                        title="Captions"
                        body={captions
                            ? `${captions.label} captions are available and shown by default. Use the CC control in the player to turn them off.`
                            : 'Captions are not available for this video.'}
                    />
                ) : null}

                <section className="ax-training-viewer__meta" aria-label="Tracking summary">
                    <div className="ax-training-viewer__fact">
                        <span>CONTENT</span>
                        <strong>{!resource ? 'Unavailable' : contentLabel(resource.type)}</strong>
                    </div>
                    <div className="ax-training-viewer__fact">
                        <span>SESSION</span>
                        <strong>{sessionLabel(engagement.status)}</strong>
                    </div>
                </section>
            </div>
        </Surface>
    );
}
