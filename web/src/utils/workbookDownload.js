/* Saving a server-built export (U245).

   The stock exports are XLSX workbooks built on the server
   (requireExport('stock')). The API call returns the whole axios response so
   the file keeps the name the server sent in Content-Disposition; the caller
   passes a fallback name for a response without one. Same pattern as
   StockCategory's section exports. */

/** The filename from a Content-Disposition header, or the fallback. */
export const attachmentName = (headers, fallback) => {
    const disposition = String(headers?.['content-disposition'] || '');
    const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
    if (encoded) {
        try { return decodeURIComponent(encoded); } catch { /* fall through to the plain name */ }
    }
    const plain = /filename="([^"]+)"/i.exec(disposition)?.[1];
    return plain || fallback;
};

/** Trigger a browser download of a Blob under the given name. */
export const downloadBlob = (blob, filename) => {
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(href);
};

/** Save a blob response under its server filename (or the fallback). */
export const saveWorkbook = (response, fallback) =>
    downloadBlob(response.data, attachmentName(response.headers, fallback));

/* A failed blob request carries its JSON error body as a Blob. Decode it so
   getApiErrorMessage shows the server's reason (for example the 422
   EXPORT_TOO_LARGE row limit) instead of a status fallback. Anything else is
   returned unchanged. */
export const readBlobError = async (error) => {
    const data = error?.response?.data;
    if (typeof Blob === 'undefined' || !(data instanceof Blob)) return error;
    try {
        const parsed = JSON.parse(await data.text());
        return { ...error, message: error.message, response: { ...error.response, data: parsed } };
    } catch {
        return error;
    }
};
