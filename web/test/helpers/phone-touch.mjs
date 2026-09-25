/* The phone layout probe on a touch screen, for fixtures whose page runs in a
   mouse context (owner request 24-Sep-2026: "Mobile me UI ache se align nahi
   hai ... bariki se Mobile ke layouts ko sahi karo").

   mobile-probe.mjs checks 44px touch targets only when the page reports a
   coarse pointer, and the anvatrix layer sizes controls for a touch screen by
   that same pointer. Most stock / vendor fixtures open their pages in a mouse
   context because their desktop assertions depend on it, so these helpers
   switch Chromium's touch emulation on for the probe only - the CDP call
   auth, filter-alignment and drawer-header already use - and off again after,
   and they fail when the page did not report a touch screen, so a probe can
   never pass by silently skipping the touch check.

       import { sweepPhoneTouch, assertPhoneTouch } from './helpers/phone-touch.mjs';

       // re-open the page at 360 / 390 / 430
       await sweepPhoneTouch(page, '/vendors/list', { results: report.phoneLayout, open: async () => { ... } });

       // the state already on screen (an open drawer) at 360 / 390 / 430
       await sweepPhoneTouch(page, 'mapping drawer', { results: report.phoneLayout, checks: DIALOG_CHECKS });

       // one width, as it is now
       await assertPhoneTouch(page, 'order detail 390', { results: report.phoneLayout });

   A sweep puts the viewport the page had back when it ends (pass or fail), so
   the fixture carries on at its own width. A context created with hasTouch
   already reports a coarse pointer: call mobile-probe.mjs directly there, as
   switching the emulation off afterwards would change that context. */
import { assertPhoneLayout, sweepPhoneLayout } from './mobile-probe.mjs';

/* With a drawer or sheet open: the floating check measures the page under it,
   and the probe's own rule is to run that check with no dialog open. */
export const DIALOG_CHECKS = Object.freeze(['overflow', 'edges', 'rows', 'tiles', 'touch']);

/* A drawer's slide-in or a toast's entrance is measured once it has run, not
   mid-scale; endless animations (a skeleton shimmer) are not waited for. */
export const settleAnimations = async (page) => {
    await page.waitForTimeout(250);
    await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'
        || animation.effect?.getTiming?.().iterations === Infinity), null, { timeout: 3000 }).catch(() => {});
};
const settle = settleAnimations;

const withTouch = async (page, fn) => {
    const cdp = await page.context().newCDPSession(page);
    const touch = (on) => cdp.send('Emulation.setTouchEmulationEnabled', on ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await touch(true);
    try {
        return await fn(touch);
    } finally {
        await touch(false).catch(() => {});
        await cdp.detach().catch(() => {});
    }
};

const requireTouch = (label, results) => {
    const mouse = results.filter((result) => !result.touch).map((result) => result.label);
    if (mouse.length) throw new Error(`Phone layout ${label}: the page did not report a touch screen (${mouse.join(', ')})`);
    return results;
};

/** sweepPhoneLayout on an emulated touch screen. Without `open`, the state on
 *  screen is resized and measured as it is. */
export const sweepPhoneTouch = async (page, label, { open, ...options } = {}) => {
    const viewport = page.viewportSize();
    try {
        return await withTouch(page, async (touch) => requireTouch(label, await sweepPhoneLayout(page, label, {
            ...options,
            open: async (width) => {
                await touch(true);
                if (open) await open(width);
                await settle(page);
            },
        })));
    } finally {
        if (viewport) await page.setViewportSize(viewport);
    }
};

/** assertPhoneLayout at the current width on an emulated touch screen. */
export const assertPhoneTouch = (page, label, options = {}) => withTouch(page, async () => {
    await settle(page);
    const result = await assertPhoneLayout(page, label, options);
    return requireTouch(label, [result])[0];
});
