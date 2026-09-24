/* Target pages' Month control for browser fixtures (Anvatrix Tools).

   TargetMonthFilter renders a month input inside Tools. From 600px the field
   is inline; below that phone Filters sheet hosts it with Done. */
import { prettyMonth } from '../../src/utils/numberFormat.js';

/** Widest viewport that still gets the Tools phone Filters sheet. */
export const PHONE_MAX_WIDTH = 599;

export const targetMonthFilter = (page) => {
    const phone = () => (page.viewportSize()?.width ?? 1440) <= PHONE_MAX_WIDTH;
    const inline = () => page.locator('input[type="month"]').first();
    const filtersFab = () => page.locator('.ax-fab-extended').filter({ hasText: 'Filters' });
    const sheet = () => page.getByRole('dialog', { name: 'Filters' });
    const sheetField = () => sheet().locator('input[type="month"]');
    const openDrawer = async () => {
        await filtersFab().click();
        await sheet().waitFor();
        return sheetField();
    };
    const closeDrawer = async (label = 'Done') => {
        await sheet().getByRole('button', { name: label, exact: true }).click();
        await sheet().waitFor({ state: 'detached' });
    };
    return {
        phone,
        bar: () => page.locator('.ax-appbar-tools').first(),
        trigger: filtersFab,
        inline,
        drawer: sheet,
        drawerField: sheetField,
        openDrawer,
        closeDrawer,
        triggerName: (value) => `Month · ${prettyMonth(value)}`,
        async pick(value) {
            if (!phone()) {
                await inline().fill(value);
                return;
            }
            await openDrawer();
            await sheetField().fill(value);
            await closeDrawer('Done');
        },
        applied: () => inline().inputValue(),
        async disabled() {
            if (!phone()) return inline().isDisabled();
            await openDrawer();
            const value = await sheetField().isDisabled();
            await closeDrawer();
            return value;
        },
    };
};
