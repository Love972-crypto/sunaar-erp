import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { trainingApi } from '../../api/training.js';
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
} from '../../components/ui/Icons.jsx';
import { formatDuration, friendlyError, normalizeResource, typeLabel } from './trainingPageUtils.js';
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
    const navigate = useNavigate();
    const [resource, setResource] = useState(null);
    const [mediaUrl, setMediaUrl] = useState('');
    const [documentSource, setDocumentSource] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [reloadKey, setReloadKey] = useState(0);
    const [viewerReady, setViewerReady] = useState(false);
    const [videoIsActive, setVideoIsActive] = useState(false);
    const [documentIsVisible, setDocumentIsVisible] = useState(false);
    const [playbackPosition, setPlaybackPosition] = useState(0);
    const [engagementRevision, setEngagementRevision] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setLoadError('');
        setResource(null);
        setMediaUrl('');
        setDocumentSource(null);
        setViewerReady(false);
        setVideoIsActive(false);
        setDocumentIsVisible(false);
        setPlaybackPosition(0);
        setEngagementRevision(0);

        const load = async () => {
            try {
                const resourceResponse = await trainingApi.getResource(resourceId, controller.signal);
                const nextResource = normalizeResource(resourceResponse.data);

                if (!['video', 'pdf', 'document'].includes(nextResource.type)) {
                    throw new Error('This resource type is not supported.');
                }
                if (!controller.signal.aborted) setResource(nextResource);

                if (nextResource.type === 'video') {
                    const ticketResponse = await trainingApi.createMediaTicket(
                        resourceId,
                        controller.signal,
                    );
                    const nextMediaUrl = ticketResponse?.data?.url;
                    if (!nextMediaUrl) throw new Error('A playable video link was not returned.');
                    if (!controller.signal.aborted) setMediaUrl(nextMediaUrl);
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
                if (!controller.signal.aborted) setLoading(false);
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
        setViewerReady(false);
        setVideoIsActive(false);
        setLoadError('Could not play this video. Try again; if it still fails, ask an administrator to check its Drive sharing.');
        void engagement.end('media_error');
    }, [engagement]);

    const handleVideoSeeked = useCallback((event) => {
        updatePlaybackPosition(event);
        const video = event.currentTarget;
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
        setLoading(true);
        setResource(null);
        setMediaUrl('');
        setDocumentSource(null);
        setLoadError('');
        setViewerReady(false);
        setVideoIsActive(false);
        setDocumentIsVisible(false);
        setPlaybackPosition(0);
        setEngagementRevision(0);
        setReloadKey((value) => value + 1);
    };
    const backAction = (
        <AppButton
            variant="text"
            icon={<IconArrowL />}
            onClick={() => navigate('/training')}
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
        >
            <AsyncContentRegion busy={loading} ready={!loading} skeleton={<ViewerSkeleton />}>
                {loadError || !resource ? (
                    <section className="training-state glass" role="alert">
                        <IconFile aria-hidden />
                        <h2>Could Not Load Resource</h2>
                        <p>{loadError || 'We could not find this training resource.'}</p>
                        <AppButton variant="secondary" onClick={retry}>
                            Try again
                        </AppButton>
                    </section>
                ) : (
                    <>
                        <section className="training-viewer-meta" aria-label="Resource details">
                            <div className="training-resource-details__item">
                                <span>TYPE</span>
                                <strong>{typeLabel(resource.type)}</strong>
                            </div>
                            <div className="training-resource-details__item">
                                <span>TOPIC</span>
                                <strong title={resource.topic}>{resource.topic || 'General'}</strong>
                            </div>
                            <div className="training-resource-details__item">
                                <span>TRACKING METRIC</span>
                                <strong>{metricLabel(resource.type)}</strong>
                            </div>
                            {resource.type === 'video' && resource.durationSeconds > 0 && (
                                <div className="training-resource-details__item">
                                    <span>DURATION</span>
                                    <strong>{formatDuration(resource.durationSeconds)}</strong>
                                </div>
                            )}
                        </section>

                        <aside className="training-tracking-notice" aria-label="Viewing activity notice">
                            <span className="training-tracking-notice__icon" aria-hidden>
                                <IconInfo />
                            </span>
                            <div className="training-tracking-notice__copy">
                                <strong>Viewing Activity Is Recorded</strong>
                                <p>{trackingCopy}</p>
                                {engagement.error && <p role="alert">{engagement.error}</p>}
                            </div>
                        </aside>

                        <section
                            className={`training-viewer-stage training-viewer-stage--${resource.type === 'video' ? 'video' : 'document'}`}
                            aria-label={`${resource.title} viewer`}
                        >
                            {resource.type === 'video' ? (
                                <video
                                    className="training-video-player"
                                    src={mediaUrl}
                                    controls
                                    controlsList="nodownload"
                                    preload="metadata"
                                    playsInline
                                    onCanPlay={() => setViewerReady(true)}
                                    onPlaying={() => setVideoIsActive(true)}
                                    onPause={suspendVideoTracking}
                                    onWaiting={suspendVideoTracking}
                                    onSeeking={suspendVideoTracking}
                                    onSeeked={handleVideoSeeked}
                                    onStalled={suspendVideoTracking}
                                    onTimeUpdate={updatePlaybackPosition}
                                    onEnded={handleVideoEnded}
                                    onError={handleVideoError}
                                >
                                    Your browser does not support the video player.
                                </video>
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

                        <section className="training-resource-details glass" aria-label="Tracking summary">
                            <div className="training-resource-details__item">
                                <span>CONTENT</span>
                                <strong>
                                    {resource.type === 'video' ? (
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
                    </>
                )}
            </AsyncContentRegion>
        </PageContainer>
    );
}
