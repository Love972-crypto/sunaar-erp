import { useEffect, useRef, useState } from 'react';
import { crmApi } from '../../../api/crm.js';
import { Section } from '../../../anvatrix/Chrome.jsx';
import { Pager, RecordList } from '../../../anvatrix/Data.jsx';
import { OccasionReminderNotifications } from '../../../components/OccasionReminderNotifications.jsx';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { businessDay } from '../../../utils/dailySession.js';
import { customerCalendarDate, customerCount } from './customerDisplay.js';

export function OccasionReminders({ user, tap }) {
    const [page, setPage] = useState(1);
    const [open, setOpen] = useState(false);
    const toggle = useRef(null);
    useEffect(() => {
        if (!tap) return;
        setPage(1);
        setOpen(true);
        const frame = requestAnimationFrame(() => {
            toggle.current?.focus({ preventScroll: true });
            toggle.current?.scrollIntoView({ block: 'center' });
        });
        return () => cancelAnimationFrame(frame);
    }, [tap]);
    const day = businessDay();
    const query = useApiQuery(['crm', 'work-queue', 'occasion-reminders', user.id, day, page],
        ({ signal }) => crmApi.occasionReminders(page, { signal }),
        { staleTime: 0, refetchOnWindowFocus: true, refetchOnReconnect: true });
    const data = query.data?.business_date === day ? query.data : null;
    const date = customerCalendarDate(data?.occasion_date);
    const caption = data ? `${date} · ${customerCount(data.total)} high-priority ${data.total === 1 ? 'customer' : 'customers'}` : undefined;
    return <Section id="tomorrow-occasion-reminders" title="Tomorrow’s occasions" sub={caption}
        open={open} onOpenChange={setOpen} toggleRef={toggle} headingLevel={3}
        actions={<OccasionReminderNotifications user={user} reminders={query.refreshError ? undefined : data || undefined} />}
        loading={query.loading} error={query.error} errorTitle="Reminders could not load" onRetry={query.refetch}
        backgroundError={query.backgroundError} updatedAt={query.updatedAt}
        empty={Boolean(data && data.total === 0)} emptyTitle="No high-priority occasions tomorrow">
        {data && <>
            <RecordList items={data.rows.map((row) => ({
                id: row.unique_customer_id,
                title: row.customer_name || row.customer_code,
                meta: row.detail,
                facts: [
                    { k: 'Call on', v: customerCalendarDate(row.due_date) },
                    { k: 'Showroom', v: row.branch_code },
                    { k: 'Customer ID', v: row.customer_code },
                    { k: 'Assigned RSO', v: row.owner_name }
                ]
            }))} />
            <Pager page={data.page} pages={data.pages} records={data.total} onGo={setPage} />
        </>}
    </Section>;
}
