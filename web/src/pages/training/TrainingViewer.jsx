import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { trainingApi } from '../../api/training.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { AppButton } from '../../components/shared/AppButton.jsx';
import { PageContainer } from '../../components/shared/PageContainer.jsx';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import {
    IconArrowL,
    IconBookOpen,
    IconClock,
    IconFile,
    IconInfo,
    IconPlay,
    IconRefresh,
} from '../../components/ui/Icons.jsx';
import { formatDuration, friendlyError, typeLabel } from './trainingPageUtils.js';
import { trainingManagementActorKey } from './trainingManageModel.js';
import { decodeTrainingViewerCaptions, decodeTrainingViewerResource, decodeTrainingViewerTicket,
    trainingViewerResourceId, trainingViewerReturnTo } from './trainingViewerModel.js';
import TrainingPdfViewer from './TrainingPdfViewer.jsx';
import { useTrainingEngagement } from './useTrainingEngagement.js';
import '../../styles/training-pages.css';

const ViewerSkeleton = () => (
    <div className="training-viewer-skeleton glass" aria-hidden="true">
        <span className="training-skeleton-line training-skeleton-line--short" />
        <span className="training-skeleton-line training-skeleton-line--title" />
        <span className="training-skeleton-line" />
        <span className="training-skeleton-line" />
    </div>
);

const metricLabel = (type) => (type === 'video' ? 'Active Watch Time' : 'Active View Time');

const sessionLabel = (status) => ({
    starting: 'Starting',
    tracking: 'Recording',
    error: 'Sync pending',
    ended: 'Ended',
}[status] || 'Ready');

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

    /* The topbar carries the section and the resource title as the page's
       only h1; PageContainer's title below then renders as an h2. */
    usePageHeaderSet({
        label: 'Training & Resources',
        title: resource?.title || 'Training Resource',
        tag: resource?.description || '',
    });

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
    const backAction = (
        <AppButton
            variant="text"
            icon={<IconArrowL />}
            onClick={() => navigate(trainingViewerReturnTo(location.state?.trainingReturnTo))}
        >
            Back to resources
        </AppButton>
    );

    const trackingCopy = resource?.type === 'video'
        ? 'Active watch time is recorded only while this video is playing and this window is active.'
        : 'Active view time is recorded while this document is visible and this window is active. This does not verify that every page was read.';

    return (
        <PageContainer
            className="training-page training-viewer-page"
            title={resource?.title || 'Training Resource'}
            subtitle={resource?.description || 'Open the approved training material in this tracked viewer.'}
            breadcrumbs={backAction}
            actions={<AppButton variant="secondary" icon={<IconRefresh />} loading={loading} onClick={retry}>Reload resource</AppButton>}
        >
            <div className="training-viewer-content">
                        <section className="training-viewer-meta" aria-label="Resource details">
                            <div className="training-resource-details__item">
                                <span>TYPE</span>
                                <strong>{resource ? typeLabel(resource.type) : loading ? 'Loading' : 'Unavailable'}</strong>
                            </div>
                            <div className="training-resource-details__item">
                                <span>TOPIC</span>
                                <strong title={resource?.topic}>{resource ? resource.topic || 'Not set' : loading ? 'Loading' : 'Unavailable'}</strong>
                            </div>
                            <div className="training-resource-details__item">
                                <span>TRACKING METRIC</span>
                                <strong>{resource ? metricLabel(resource.type) : 'Awaiting resource'}</strong>
                            </div>
                                <div className="training-resource-details__item">
                                    <span>DURATION</span>
                                    <strong>{!resource ? 'Unavailable' : resource.type !== 'video' ? 'Not applicable'
                                        : resource.durationSeconds === null ? 'Not set' : formatDuration(resource.durationSeconds)}</strong>
                                </div>
                        </section>

                        <aside className="training-tracking-notice" aria-label="Viewing activity notice">
                            <span className="training-tracking-notice__icon" aria-hidden>
                                <IconInfo />
                            </span>
                            <div className="training-tracking-notice__copy">
                                <strong>Viewing activity</strong>
                                <p>{resource ? trackingCopy : 'Activity can be recorded after the resource is available. Keep this window active while viewing.'}</p>
                                {engagement.error && <p role="alert">{engagement.error}</p>}
                            </div>
                        </aside>

                        <section
                            className={`training-viewer-stage training-viewer-stage--${resource?.type === 'video' && !loadError ? 'video' : 'document'}`}
                            aria-label={`${resource?.title || 'Training resource'} viewer`}
                        >
                            <AsyncContentRegion className="training-viewer-media-region" minHeight={0}
                                busy={loading} ready={!loading} skeleton={<ViewerSkeleton />}>
                            {loadError || !resource ? (
                                <section className="training-viewer-source-error" role="alert">
                                    <IconFile aria-hidden />
                                    <h2>Could not load resource</h2>
                                    <p>{loadError || 'We could not find this training resource.'}</p>
                                    <AppButton variant="secondary" onClick={retry}>Try again</AppButton>
                                </section>
                            ) : resource.type === 'video' ? (
                                <>
                                <video
                                    className="training-video-player"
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
                                    {captions && (
                                        <track
                                            kind="captions"
                                            src={captions.url}
                                            srcLang={captions.srclang}
                                            label={captions.label}
                                            default
                                        />
                                    )}
                                    Your browser does not support the video player.
                                </video>
                                {(videoState === 'loading' || videoState === 'buffering') && (
                                    <div className="training-viewer-video-status" role="status">
                                        {videoState === 'loading' ? 'Loading video' : 'Buffering video'}
                                    </div>
                                )}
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
                            </AsyncContentRegion>
                        </section>

                        {/* Captions are optional (owner OQ-18). With a caption
                            file the player carries a default track and the note
                            points at the CC control; without one the note says
                            so instead of leaving the CC control silently absent. */}
                        {resource?.type === 'video' && !loadError && (
                            <div className="training-tracking-notice training-captions-note" role="note" aria-label="Captions">
                                <span className="training-tracking-notice__icon" aria-hidden>
                                    <IconInfo />
                                </span>
                                <div className="training-tracking-notice__copy">
                                    <strong>Captions</strong>
                                    <p>
                                        {captions
                                            ? `${captions.label} captions are available and shown by default. Use the CC control in the player to turn them off.`
                                            : 'Captions are not available for this video.'}
                                    </p>
                                </div>
                            </div>
                        )}

                        <section className="training-resource-details glass" aria-label="Tracking summary">
                            <div className="training-resource-details__item">
                                <span>CONTENT</span>
                                <strong>
                                    {!resource ? 'Unavailable' : resource.type === 'video' ? (
                                        <><IconPlay /> Video</>
                                    ) : resource.type === 'pdf' ? (
                                        <><IconFile /> PDF</>
                                    ) : (
                                        <><IconBookOpen /> Document</>
                                    )}
                                </strong>
                            </div>
                            <div className="training-resource-details__item">
                                <span>SESSION</span>
                                <strong>
                                    <IconClock /> {sessionLabel(engagement.status)}
                                </strong>
                            </div>
                        </section>
            </div>
        </PageContainer>
    );
}
