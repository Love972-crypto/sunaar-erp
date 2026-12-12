import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import { Button } from '../anvatrix/Button.jsx';
import { hasPhoneReminders, phoneReminders, reminderOwner, selectReminderAccount } from '../utils/occasionNotifications.js';
import { businessDay } from '../utils/dailySession.js';

export function OccasionReminderNotifications({ reminders, user }) {
    const owner = reminderOwner(user);
    const [mode, setMode] = useState(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const renewed = useRef('');
    const grantRequest = useRef(null);
    const day = reminders?.business_date;
    const occasion = reminders?.occasion_date;
    const count = reminders?.total;
    const supported = Boolean(owner && hasPhoneReminders());

    useEffect(() => {
        if (!supported) return;
        let active = true;
        const sync = () => selectReminderAccount(user).then((s) => {
            if (active) setMode(s.enabled ? (s.allowed ? 'on' : 'muted') : 'off');
        }).catch(() => { if (active) setMode(null); });
        sync();
        window.addEventListener('focus', sync);
        return () => { active = false; window.removeEventListener('focus', sync); };
    }, [supported, owner]);

    async function renew() {
        const key = owner + '/' + businessDay();
        if (renewed.current === key) return;
        if (grantRequest.current?.key === key) return grantRequest.current.promise;
        const promise = (async () => {
            const { data } = await api.post('/crm/occasion-reminders/notification-grant');
            const base = new URL(api.defaults.baseURL.replace(/\/$/, '') + '/', location.origin);
            await phoneReminders.configure({ owner, grant: data.grant, endpoint: new URL('mobile/reminder-count', base).href });
            renewed.current = key;
        })();
        grantRequest.current = { key, promise };
        try { await promise; } finally { if (grantRequest.current?.promise === promise) grantRequest.current = null; }
    }

    useEffect(() => {
        if (!supported || mode !== 'on' || day !== businessDay() || !Number.isInteger(count)) return;
        let active = true;
        renew().then(() => {
            if (active) return phoneReminders.present({ owner, day, occasion, count });
        }).catch(() => { if (active) setMessage('Phone reminders could not sync. Your in-app list is available.'); });
        return () => { active = false; };
    }, [supported, owner, mode, day, occasion, count]);

    async function toggle() {
        setBusy(true);
        setMessage('');
        try {
            if (mode === 'on') {
                await phoneReminders.disable({ owner });
                renewed.current = '';
                setMode('off');
            } else if (mode === 'muted' || mode === 'settings') {
                await phoneReminders.settings();
            } else {
                const permission = await phoneReminders.ask();
                if (!permission.allowed) { setMode('settings'); return; }
                await renew();
                setMode('on');
            }
        } catch { setMessage('Phone reminders could not sync. Your in-app list is available.'); }
        finally { setBusy(false); }
    }

    async function testReminder() {
        setBusy(true);
        setMessage('');
        try {
            await renew();
            const { state } = await phoneReminders.testConnectedReminder({ owner });
            if (state === 'posted') {
                setMessage('Reminder sent. Open the notification shade and tap Tomorrow’s occasions.');
            } else if (state === 'empty') {
                setMessage('Your ERP has no high-priority occasions for tomorrow.');
            } else if (state === 'blocked') {
                setMode('muted');
                setMessage('Allow occasion notifications in Android settings.');
            } else if (state === 'expired' || state === 'disabled') {
                renewed.current = '';
                setMode('off');
                setMessage('Enable phone reminders again for this account.');
            } else {
                setMessage('The reminder could not be verified. Check the USB connection and retry.');
            }
        } catch {
            setMessage('The reminder could not be verified. Check the USB connection and retry.');
        } finally {
            setBusy(false);
        }
    }

    if (!supported || !mode) return null;
    const label = mode === 'on' ? 'Turn off phone reminders'
        : mode === 'muted' || mode === 'settings' ? 'Phone notification settings' : 'Enable phone reminders';
    return <div>
        <Button size="sm" variant="secondary" label={label} disabled={busy} onClick={toggle} />
        {import.meta.env.VITE_CONNECTED_UAT === 'true' && mode === 'on' && (
            <Button size="sm" variant="secondary" label="Test phone reminder" disabled={busy} onClick={testReminder} />
        )}
        {message && <p role="status">{message}</p>}
    </div>;
}
