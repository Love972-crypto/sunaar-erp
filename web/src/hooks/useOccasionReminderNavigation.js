import { useEffect, useRef } from 'react';
import { confirmedCallDay } from '../utils/dailySession.js';
import { hasPhoneReminders, phoneReminders, reminderOwner } from '../utils/occasionNotifications.js';

export function useOccasionReminderNavigation(user, navigate) {
    const owner = reminderOwner(user);
    const go = useRef(navigate);
    go.current = navigate;
    useEffect(() => {
        if (!owner || !hasPhoneReminders()) return;
        let active = true;
        async function openPending() {
            if (!active || document.visibilityState === 'hidden') return;
            const token = localStorage.getItem('sunaar.token');
            try {
                if (!token || !confirmedCallDay(token)) return;
                const result = await phoneReminders.takeOpen({ owner });
                if (!result?.open || !active || localStorage.getItem('sunaar.token') !== token || !confirmedCallDay(token)) return;
                const path = '/crm/follow-ups';
                go.current(path, { replace: window.location.pathname === path, state: { openOccasionReminders: true } });
            } catch {
                // The login gate handles expired sessions. Older APKs have no tap bridge.
            }
        }
        // A cold launch may have received the tap before the WebView or login was ready.
        queueMicrotask(openPending);
        window.addEventListener('sunaar:open-occasion-reminders', openPending);
        window.addEventListener('focus', openPending);
        document.addEventListener('resume', openPending);
        document.addEventListener('visibilitychange', openPending);
        return () => {
            active = false;
            window.removeEventListener('sunaar:open-occasion-reminders', openPending);
            window.removeEventListener('focus', openPending);
            document.removeEventListener('resume', openPending);
            document.removeEventListener('visibilitychange', openPending);
        };
    }, [owner]);
}
