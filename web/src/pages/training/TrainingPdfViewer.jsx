import { useEffect, useRef, useState } from 'react';
import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url';
import { IconArrowL, IconArrowR, IconFile } from '../../components/ui/Icons.jsx';
import { calculateFitPageScale } from './trainingPdfLayout.js';
import { trainingPdfRenderMatches } from './trainingViewerModel.js';
import { Button } from '../../anvatrix/Button.jsx';


GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2;
const ZOOM_STEP = 0.25;
const DOCUMENT_LOAD_TIMEOUT_MS = 120_000;

const visibleRatio = (element) => {
    const rect = element.getBoundingClientRect();
    const visibleWidth = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
    const visibleHeight = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
    const area = Math.max(1, rect.width * rect.height);
    return (visibleWidth * visibleHeight) / area;
};

export default function TrainingPdfViewer({
    source,
    title = 'Training document',
    onReady,
    onError,
    onRetry,
    onVisibilityChange,
}) {
    const rootRef = useRef(null);
    const viewportRef = useRef(null);
    const canvasRef = useRef(null);
    const readyAnnouncedRef = useRef(false);
    const retryPendingRef = useRef(false);
    const onReadyRef = useRef(onReady);
    const onErrorRef = useRef(onError);
    const onRetryRef = useRef(onRetry);
    const onVisibilityChangeRef = useRef(onVisibilityChange);

    const [pdfDocument, setPdfDocument] = useState(null);
    const [loadedSource, setLoadedSource] = useState(null);
    const [pageNumber, setPageNumber] = useState(1);
    const [pageCount, setPageCount] = useState(0);
    const [zoom, setZoom] = useState(1);
    const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
    const [loading, setLoading] = useState(true);
    const [loadingProgress, setLoadingProgress] = useState(null);
    const [rendering, setRendering] = useState(false);
    const [completedRender, setCompletedRender] = useState(null);
    const [error, setError] = useState('');
    const [retryKey, setRetryKey] = useState(0);
    const hasCurrentPage = loadedSource === source && trainingPdfRenderMatches(completedRender, {
        document: pdfDocument, page: pageNumber, zoom,
        width: viewportSize.width, height: viewportSize.height,
    });
    const pageBusy = loading || rendering || Boolean(!error && (loadedSource !== source || (pdfDocument && !hasCurrentPage)));
    const controlsDisabled = !pdfDocument || Boolean(error) || pageBusy;

    onReadyRef.current = onReady;
    onErrorRef.current = onError;
    onRetryRef.current = onRetry;
    onVisibilityChangeRef.current = onVisibilityChange;

    useEffect(() => {
        const element = rootRef.current;
        if (!element) return undefined;

        const notify = (ratio) => {
            onVisibilityChangeRef.current?.(ratio >= 0.5);
        };

        if ('IntersectionObserver' in window) {
            const observer = new IntersectionObserver(
                ([entry]) => notify(entry.isIntersecting ? entry.intersectionRatio : 0),
                { threshold: [0, 0.5, 1] },
            );
            observer.observe(element);
            return () => {
                observer.disconnect();
                onVisibilityChangeRef.current?.(false);
            };
        }

        const measureVisibility = () => notify(visibleRatio(element));
        measureVisibility();
        window.addEventListener('scroll', measureVisibility, true);
        window.addEventListener('resize', measureVisibility);
        return () => {
            window.removeEventListener('scroll', measureVisibility, true);
            window.removeEventListener('resize', measureVisibility);
            onVisibilityChangeRef.current?.(false);
        };
    }, []);

    useEffect(() => {
        const element = viewportRef.current;
        if (!element) return undefined;

        const measure = () => {
            const styles = window.getComputedStyle(element);
            const horizontalPadding = (
                (Number.parseFloat(styles.paddingLeft) || 0)
                + (Number.parseFloat(styles.paddingRight) || 0)
            );
            const verticalPadding = (
                (Number.parseFloat(styles.paddingTop) || 0)
                + (Number.parseFloat(styles.paddingBottom) || 0)
            );
            const nextSize = {
                width: Math.max(1, Math.floor(element.clientWidth - horizontalPadding)),
                height: Math.max(1, Math.floor(element.clientHeight - verticalPadding)),
            };
            setViewportSize((current) => (
                current.width === nextSize.width && current.height === nextSize.height
                    ? current
                    : nextSize
            ));
        };

        measure();
        if ('ResizeObserver' in window) {
            const observer = new ResizeObserver(measure);
            observer.observe(element);
            return () => observer.disconnect();
        }

        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
    }, []);

    useEffect(() => {
        let active = true;
        let loadingTask = null;
        let loadTimeout = null;
        let timedOut = false;
        /* Destroying a loading task whose PDF bytes are still downloading makes
           pdf.js terminate its worker mid-fetch, and the worker then throws an
           uncatchable 'Worker was terminated'. So a task is destroyed at once
           only after its promise has settled; otherwise the destroy waits for
           the settle. The .then below already destroys a document that
           arrives after the load went inactive. */
        let settled = false;
        const destroyWhenSettled = (task) => {
            if (!task) return;
            if (settled) {
                void task.destroy().catch(() => {});
                return;
            }
            void task.promise.catch(() => {}).finally(() => task.destroy().catch(() => {}));
        };

        setLoading(true);
        setLoadingProgress(null);
        setRendering(false);
        setCompletedRender(null);
        setError('');
        setPdfDocument(null);
        setLoadedSource(null);
        setPageNumber(1);
        setPageCount(0);
        setZoom(1);
        readyAnnouncedRef.current = false;

        try {
            if (!source?.url) throw new TypeError('PDF source URL is required.');
            loadingTask = getDocument(source);
            loadingTask.promise.then(() => { settled = true; }, () => { settled = true; });
            loadTimeout = window.setTimeout(() => {
                if (!active) return;
                timedOut = true;
                retryPendingRef.current = false;
                setLoading(false);
                setLoadingProgress(null);
                setError('This document took too long to load. Try again.');
                const timeoutError = new Error('Training document load timed out.');
                onErrorRef.current?.(timeoutError);
                destroyWhenSettled(loadingTask);
            }, DOCUMENT_LOAD_TIMEOUT_MS);
            loadingTask.onProgress = ({ loaded, total }) => {
                if (!active || timedOut || !Number.isFinite(total) || total <= 0) return;
                setLoadingProgress(Math.min(100, Math.max(0, Math.round((loaded / total) * 100))));
            };
            loadingTask.promise
                .then((documentProxy) => {
                    if (!active || timedOut) {
                        void documentProxy.destroy().catch(() => {});
                        return;
                    }
                    if (!Number.isSafeInteger(documentProxy.numPages) || documentProxy.numPages < 1) {
                        throw new Error('This document has no displayable pages.');
                    }
                    retryPendingRef.current = false;
                    setPdfDocument(documentProxy);
                    setLoadedSource(source);
                    setPageCount(documentProxy.numPages);
                    setLoading(false);
                    setLoadingProgress(null);
                    window.clearTimeout(loadTimeout);
                })
                .catch((loadError) => {
                    if (!active || timedOut || loadError?.name === 'AbortException') return;
                    retryPendingRef.current = false;
                    window.clearTimeout(loadTimeout);
                    setLoading(false);
                    setLoadingProgress(null);
                    setError('Could not display this document. Try loading it again.');
                    onErrorRef.current?.(loadError);
                });
        } catch (loadError) {
            retryPendingRef.current = false;
            window.clearTimeout(loadTimeout);
            setLoading(false);
            setLoadingProgress(null);
            setError('Could not display this document. Try loading it again.');
            onErrorRef.current?.(loadError);
        }

        return () => {
            active = false;
            window.clearTimeout(loadTimeout);
            destroyWhenSettled(loadingTask);
        };
    }, [retryKey, source]);

    useEffect(() => {
        if (!pdfDocument || loadedSource !== source || !viewportSize.width || !viewportSize.height || !canvasRef.current) {
            return undefined;
        }

        let active = true;
        let renderTask = null;
        setRendering(true);
        setError('');

        pdfDocument.getPage(pageNumber)
            .then((page) => {
                if (!active) return null;

                const baseViewport = page.getViewport({ scale: 1 });
                const fitScale = calculateFitPageScale({
                    pageWidth: baseViewport.width,
                    pageHeight: baseViewport.height,
                    availableWidth: viewportSize.width,
                    availableHeight: viewportSize.height,
                });
                const viewport = page.getViewport({ scale: fitScale * zoom });
                const canvas = canvasRef.current;
                const context = canvas?.getContext('2d', { alpha: false });
                if (!canvas || !context) throw new Error('PDF canvas is unavailable.');

                canvas.width = Math.max(1, Math.ceil(viewport.width));
                canvas.height = Math.max(1, Math.ceil(viewport.height));
                renderTask = page.render({ canvasContext: context, viewport });
                return renderTask.promise;
            })
            .then(() => {
                if (!active) return;
                setRendering(false);
                setCompletedRender({ document: pdfDocument, page: pageNumber, zoom,
                    width: viewportSize.width, height: viewportSize.height });
                if (!readyAnnouncedRef.current) {
                    readyAnnouncedRef.current = true;
                    onReadyRef.current?.();
                }
            })
            .catch((renderError) => {
                if (!active || renderError?.name === 'RenderingCancelledException') return;
                setRendering(false);
                setError('Could not render this page. Try loading the document again.');
                onErrorRef.current?.(renderError);
            });

        return () => {
            active = false;
            if (renderTask) renderTask.cancel();
        };
    }, [pageNumber, pdfDocument, viewportSize, zoom, source, loadedSource]);

    useEffect(() => {
        viewportRef.current?.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }, [pageNumber]);

    const retry = () => {
        if (retryPendingRef.current) return;
        retryPendingRef.current = true;
        setLoading(true);
        setError('');
        setCompletedRender(null);
        onRetryRef.current?.();
        setRetryKey((value) => value + 1);
    };
    const zoomOut = () => setZoom((value) => Math.max(MIN_ZOOM, value - ZOOM_STEP));
    const zoomIn = () => setZoom((value) => Math.min(MAX_ZOOM, value + ZOOM_STEP));

    return (
        <section
            ref={rootRef}
            className="training-pdf-viewer"
            aria-label={`${title} document viewer`}
        >
                <div
                    className="training-pdf-viewer__toolbar"
                    role="toolbar"
                    aria-label="Document controls"
                >
                    <div className="training-pdf-viewer__toolbar-group">
                        <Button
                            variant="secondary"
                            icon={<IconArrowL />}
                            aria-label="Previous page"
                            disabled={pageNumber <= 1 || controlsDisabled}
                            onClick={() => setPageNumber((value) => Math.max(1, value - 1))}
                        >
                            Previous
                        </Button>
                        <span
                            className="training-pdf-viewer__page-status"
                            role="status"
                            aria-live="polite"
                        >
                            {error ? 'Pages unavailable' : pageCount
                                ? `${hasCurrentPage ? 'Page' : 'Loading page'} ${pageNumber} of ${pageCount}`
                                : 'Loading pages'}
                        </span>
                        {/* Button has no trailing-icon prop: `iconRight` reached the
                            DOM as an unknown attribute (a React warning) and Next
                            lost the arrow Previous has, so the pager's two ends
                            differed (106px against 62px on a phone). The arrow
                            follows the word as a child. */}
                        <Button
                            variant="secondary"
                            aria-label="Next page"
                            disabled={pageNumber >= pageCount || controlsDisabled}
                            onClick={() => setPageNumber((value) => Math.min(pageCount, value + 1))}
                        >
                            <span>Next</span>
                            <IconArrowR />
                        </Button>
                    </div>
                    <div className="training-pdf-viewer__toolbar-group">
                        <Button
                            variant="secondary"
                            disabled={zoom <= MIN_ZOOM || controlsDisabled}
                            onClick={zoomOut}
                        >
                            Zoom out
                        </Button>
                        <output
                            className="training-pdf-viewer__page-status"
                            aria-label="Zoom level"
                            aria-live="polite"
                        >
                            {zoom === 1 ? 'Fit page' : `${Math.round(zoom * 100)}%`}
                        </output>
                        <Button
                            variant="secondary"
                            disabled={zoom >= MAX_ZOOM || controlsDisabled}
                            onClick={zoomIn}
                        >
                            Zoom in
                        </Button>
                    </div>
                </div>

            <div
                ref={viewportRef}
                className="training-pdf-viewer__viewport"
                aria-busy={pageBusy || undefined}
                aria-label={hasCurrentPage && !error
                    ? `${title}, page ${pageNumber} document area` : `${title} document area`}
                role="region"
                tabIndex={0}
            >
                <canvas
                    ref={canvasRef}
                    className="training-pdf-viewer__canvas"
                    role="img"
                    aria-label={hasCurrentPage ? `Page ${pageNumber} of ${pageCount}: ${title}` : undefined}
                    hidden={Boolean(error) || loading || !hasCurrentPage}
                />

                {pageBusy && !error && (
                    <div className="training-pdf-viewer__loading" role="status" aria-live="polite">
                        <IconFile aria-hidden />
                        <span>
                            {!loading && pageCount ? `Loading page ${pageNumber}` : loadingProgress === null
                                ? 'Loading document'
                                : `Loading document ${loadingProgress}%`}
                        </span>
                    </div>
                )}

                {error && (
                    <div className="training-pdf-viewer__error" role="alert">
                        <IconFile aria-hidden />
                        <span>{error}</span>
                        <Button variant="secondary" onClick={retry} disabled={loading}>
                            Try again
                        </Button>
                    </div>
                )}
            </div>
        </section>
    );
}
