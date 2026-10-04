import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button, IconButton } from '../../../anvatrix/Button.jsx';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.jsx';
import { PhotoLightbox } from '../../../components/ui/PhotoLightbox.jsx';
import { SafeProductImg } from '../../../components/vendor/SafeProductImg.jsx';
import { salesApi } from '../../../api/sales.js';
import { getApiErrorMessage } from '../../../utils/errorText.js';
import {
    MAX_PIECE_PHOTOS,
    PIECE_PHOTO_ACCEPT,
    addPhotosBlockedReason,
    checkPhotoPick,
    isCompletePieceKey,
    photoCountText,
    pieceIdentity,
    pieceKeyOf,
    refusedPhotosText,
    uploadPercent,
} from './whatIsSoldPhotosModel.js';
import '../../../anvatrix/piece-photos.css';

/* Photos of one sold piece on What Is Sold (owner request 4-Oct-2026): up to
   five, shown to the vendor on the replacement order line the piece becomes.
   `piece` is the What Is Sold row; `canEdit` shows Add and Remove (the roles
   that send What Is Sold orders). Every URL is a short-lived signed link the
   list call hands out, so a plain <img> loads it. */
export function WhatIsSoldPhotos({ piece, canEdit = false }) {
    const identity = pieceIdentity(piece);
    const { saleDate, branchCode, invoiceNo, tagId } = pieceKeyOf(piece);
    const key = useMemo(() => ({ saleDate, branchCode, invoiceNo, tagId }), [saleDate, branchCode, invoiceNo, tagId]);
    const complete = isCompletePieceKey(key);
    const label = [piece?.productName, piece?.tagId ? `tag ${piece.tagId}` : ''].filter(Boolean).join(' · ') || 'this piece';

    const [list, setList] = useState({ status: 'loading', photos: [], error: '' });
    const [uploading, setUploading] = useState(null);
    const [actionError, setActionError] = useState('');
    const [removeTarget, setRemoveTarget] = useState(null);
    const [removing, setRemoving] = useState(false);
    const [viewIndex, setViewIndex] = useState(null);
    const inputRef = useRef(null);
    const addRef = useRef(null);
    const loadRef = useRef(0);
    const identityRef = useRef(identity);
    identityRef.current = identity;
    const hintId = useId();

    const load = useCallback(async () => {
        const request = ++loadRef.current;
        if (!complete) {
            setList({ status: 'error', photos: [], error: 'This piece has no complete sale details, so it cannot have photos.' });
            return;
        }
        setList((current) => ({ ...current, status: 'loading', error: '' }));
        try {
            const result = await salesApi.whatIsSoldPhotos(key);
            if (request !== loadRef.current) return;
            setList({ status: 'ready', photos: Array.isArray(result?.photos) ? result.photos : [], error: '' });
        } catch (error) {
            if (request !== loadRef.current) return;
            setList({ status: 'error', photos: [], error: getApiErrorMessage(error, 'The photos could not be loaded.') });
        }
    }, [key, complete]);

    useEffect(() => {
        setActionError('');
        setViewIndex(null);
        load();
        return () => { loadRef.current += 1; };
    }, [load]);

    /* A reply for a piece that is no longer shown is dropped. */
    const applyReply = (startedFor, result) => {
        if (identityRef.current !== startedFor) return;
        loadRef.current += 1;
        setList({ status: 'ready', photos: Array.isArray(result?.photos) ? result.photos : [], error: '' });
    };

    const loaded = list.status === 'ready';
    const photos = loaded ? list.photos : [];
    const count = loaded ? photos.length : null;
    const busy = uploading !== null || removing;
    const blockedReason = addPhotosBlockedReason({ count: count ?? 0, loaded });

    const onPick = async (event) => {
        const picked = Array.from(event.target.files || []);
        // Clear the input so the same file can be chosen again after a refusal.
        event.target.value = '';
        if (!picked.length || !loaded) return;
        const { accepted, refused } = checkPhotoPick(picked, photos.length);
        const refusedText = refusedPhotosText(refused);
        setActionError(refusedText);
        if (!accepted.length) return;
        const startedFor = identity;
        setUploading({ files: accepted.length, percent: 0 });
        try {
            const result = await salesApi.whatIsSoldAddPhotos(key, accepted, {
                onUploadProgress: (progress) => setUploading((current) => (current
                    ? { ...current, percent: uploadPercent(progress) }
                    : current)),
            });
            applyReply(startedFor, result);
        } catch (error) {
            if (identityRef.current !== startedFor) return;
            const message = getApiErrorMessage(error, 'The photos could not be added. Try again.');
            setActionError([refusedText, message].filter(Boolean).join(' '));
            // The count may have changed meanwhile (another upload): show the real one.
            if (error?.response?.data?.code === 'PHOTO_LIMIT') load();
        } finally {
            setUploading(null);
        }
    };

    const confirmRemove = async () => {
        if (!removeTarget) return;
        const startedFor = identity;
        setRemoving(true);
        setActionError('');
        try {
            const result = await salesApi.whatIsSoldRemovePhoto(removeTarget.id, key);
            setViewIndex(null);
            applyReply(startedFor, result);
        } catch (error) {
            if (identityRef.current === startedFor) {
                setActionError(getApiErrorMessage(error, 'The photo could not be removed. Try again.'));
                if (error?.response?.data?.code === 'PHOTO_NOT_FOUND') load();
            }
        } finally {
            setRemoving(false);
            setRemoveTarget(null);
        }
    };

    const progressText = uploading
        ? `Uploading ${uploading.files} photo${uploading.files === 1 ? '' : 's'}${uploading.percent === null ? '…' : ` · ${uploading.percent}%`}`
        : '';
    const hint = canEdit && loaded && !busy ? blockedReason : '';

    return (
        <section className="wis-photos" aria-label={`Photos of ${label}`} aria-busy={list.status === 'loading' || busy || undefined}>
            <div className="wis-photos__head">
                <span className="wis-photos__title">Photos for the vendor</span>
                {loaded ? <span className="wis-photos__count">{photoCountText(count)}</span> : null}
                {canEdit ? (
                    <>
                        <Button
                            ref={addRef}
                            label="Add photos"
                            variant="secondary"
                            size="sm"
                            icon="plus"
                            loading={uploading !== null}
                            disabled={Boolean(blockedReason) || busy}
                            aria-describedby={hint ? hintId : undefined}
                            onClick={() => inputRef.current?.click()}
                        />
                        <input
                            ref={inputRef}
                            type="file"
                            multiple
                            hidden
                            accept={PIECE_PHOTO_ACCEPT}
                            aria-label={`Choose up to ${MAX_PIECE_PHOTOS} photos of ${label}`}
                            onChange={onPick}
                        />
                    </>
                ) : null}
            </div>
            {hint ? <p id={hintId} className="wis-photos__note">{hint}</p> : null}
            {progressText ? <p className="wis-photos__note" role="status">{progressText}</p> : null}

            {list.status === 'loading' ? <p className="wis-photos__note" role="status">Loading photos…</p> : null}
            {list.status === 'error' ? (
                <div className="wis-photos__error" role="alert">
                    <span>{list.error}</span>
                    {complete ? <Button label="Try again" variant="secondary" size="sm" onClick={load} /> : null}
                </div>
            ) : null}
            {loaded && photos.length === 0 ? (
                <p className="wis-photos__note">
                    No photos yet.{canEdit ? ` Add up to ${MAX_PIECE_PHOTOS} so the vendor sees this design.` : ''}
                </p>
            ) : null}
            {loaded && photos.length > 0 ? (
                <ul className="wis-photos__grid">
                    {photos.map((photo, index) => (
                        <li key={photo.id} className="wis-photos__item">
                            <Button
                                variant="ghost"
                                className="wis-photos__thumb"
                                aria-label={`Open photo ${index + 1} of ${photos.length}`}
                                onClick={() => setViewIndex(index)}
                            >
                                <SafeProductImg src={photo.url} alt={`Photo ${index + 1} of ${label}`} />
                            </Button>
                            {canEdit ? (
                                <IconButton
                                    label={`Remove photo ${index + 1}`}
                                    icon="trash"
                                    size="sm"
                                    variant="danger"
                                    className="wis-photos__remove"
                                    disabled={busy}
                                    onClick={() => setRemoveTarget(photo)}
                                />
                            ) : null}
                        </li>
                    ))}
                </ul>
            ) : null}
            {actionError ? <p className="wis-photos__error" role="alert">{actionError}</p> : null}

            <PhotoLightbox
                open={viewIndex !== null && photos.length > 0}
                onClose={() => setViewIndex(null)}
                photos={photos.map((photo, index) => ({
                    url: photo.url,
                    alt: `Photo ${index + 1} of ${label}`,
                    caption: `${label} · photo ${index + 1} of ${photos.length}`,
                }))}
                index={viewIndex ?? 0}
                onIndexChange={setViewIndex}
            />
            <ConfirmDialog
                open={Boolean(removeTarget)}
                title="Remove this photo?"
                message="It is removed for good. If this piece is already on a vendor order, the vendor stops seeing it."
                confirmLabel="Remove photo"
                busy={removing}
                onConfirm={confirmRemove}
                onCancel={() => { if (!removing) setRemoveTarget(null); }}
                fallbackFocusRef={addRef}
            />
        </section>
    );
}

export default WhatIsSoldPhotos;
