/* The target pages' Month control for browser fixtures (U225).

   web/src/pages/targets/TargetMonthFilter.jsx puts the Month AppInput inside
   the shared AppFilterBar. From 768px the field is inline in the page toolbar
   and a pick applies at once. Below 768px the toolbar shows one
   "Month · <month>" button that opens the phone filter drawer, where a pick
   stays a draft until "Apply month"; Close drops it. The page's unsaved-draft
   guard runs on Apply exactly as it does on an inline pick.

   These helpers drive whichever copy the viewport shows, the way a user
   would, so a fixture never fills the hidden inline field on a phone. */
import { prettyMonth } from '../../src/utils/numberFormat.js';

/** Widest viewport that still gets the phone drawer (AppFilterBar hides its
 *  inline row below 48rem). */
export const PHONE_MAX_WIDTH = 767;

export const targetMonthFilter = (page) => {
    const phone = () => (page.viewportSize()?.width ?? 1440) <= PHONE_MAX_WIDTH;
    const bar = () => page.locator('.tgx-month-filter');
    const trigger = () => bar().locator('.app-filter-bar__mobile').getByRole('button', { name: /^Month · / });
    const inline = () => bar().locator('.app-filter-bar__desktop').getByLabel('Month', { exact: true });
    const drawer = () => page.getByRole('dialog', { name: /^Month · / });
    const drawerField = () => drawer().getByLabel('Month', { exact: true });
    const openDrawer = async () => {
        await trigger().click();
        await drawer().waitFor();
        return drawerField();
    };
    const closeDrawer = async (label = 'Close') => {
        await drawer().getByRole('button', { name: label, exact: true }).click();
        await drawer().waitFor({ state: 'detached' });
    };
    return {
        phone, bar, trigger, inline, drawer, drawerField, openDrawer, closeDrawer,
        /** The trigger's accessible name for a month key, e.g. "Month · Sep 2026". */
        triggerName: (value) => `Month · ${prettyMonth(value)}`,
        /** Picks a month at the current width: inline from 768px; below it
         *  through the drawer's button, the field and "Apply month". */
        async pick(value) {
            if (!phone()) { await inline().fill(value); return; }
            await openDrawer();
            await drawerField().fill(value);
            await closeDrawer('Apply month');
        },
        /** The month the page shows. The inline copy always holds it, even
         *  while AppFilterBar hides it on a phone. */
        applied: () => inline().inputValue(),
        /** Whether the Month field the user can reach is disabled; on a phone
         *  the drawer is opened to look and closed again. */
        async disabled() {
            if (!phone()) return inline().isDisabled();
            await openDrawer();
            const value = await drawerField().isDisabled();
            await closeDrawer();
            return value;
        },
    };
};
