import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateFitPageScale } from '../src/pages/training/trainingPdfLayout.js';

const widths = [360, 390, 430, 768, 1024, 1280, 1440];
const pages = [
    { name: 'portrait PDF', width: 595, height: 842 },
    { name: 'landscape slides', width: 960, height: 540 },
];

for (const screenWidth of widths) {
    for (const page of pages) {
        test(`${page.name} fully fits at ${screenWidth}px`, () => {
            const availableWidth = Math.max(1, screenWidth - 64);
            const availableHeight = screenWidth < 768 ? 608 : 720;
            const scale = calculateFitPageScale({
                pageWidth: page.width,
                pageHeight: page.height,
                availableWidth,
                availableHeight,
            });

            const roundingTolerance = 1e-9;
            assert.ok((page.width * scale) <= availableWidth + roundingTolerance);
            assert.ok((page.height * scale) <= availableHeight + roundingTolerance);
            assert.ok(scale > 0 && scale <= 1);
        });
    }
}

test('fit calculation falls back safely before dimensions are measured', () => {
    assert.equal(calculateFitPageScale({
        pageWidth: 595,
        pageHeight: 842,
        availableWidth: 0,
        availableHeight: 0,
    }), 1);
});
