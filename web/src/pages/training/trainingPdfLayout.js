const positive = (value) => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 0;
};

/**
 * Scale one PDF page so its complete bounds fit inside the available viewer.
 * User zoom is applied separately so zoomed pages can intentionally scroll.
 */
export const calculateFitPageScale = ({
    pageWidth,
    pageHeight,
    availableWidth,
    availableHeight,
}) => {
    const width = positive(pageWidth);
    const height = positive(pageHeight);
    const viewerWidth = positive(availableWidth);
    const viewerHeight = positive(availableHeight);

    if (!width || !height || !viewerWidth || !viewerHeight) return 1;
    return Math.min(1, viewerWidth / width, viewerHeight / height);
};

