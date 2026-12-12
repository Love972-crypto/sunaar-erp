import { Capacitor, registerPlugin } from '@capacitor/core';

export const phoneReminders = registerPlugin('OccasionReminders');
export const hasPhoneReminders = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('OccasionReminders');
export const reminderOwner = (user) => user?.account_type === 'employee' && user.role === 'user' && user.id ? String(user.id) : '';

export function selectReminderAccount(user) {
    if (hasPhoneReminders()) return phoneReminders.selectAccount({ owner: reminderOwner(user) });
    return Promise.resolve();
}
