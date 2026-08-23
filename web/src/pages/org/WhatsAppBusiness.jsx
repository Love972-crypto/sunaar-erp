import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { whatsappApi } from '../../api/whatsapp.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    AppButton,
    AppDataTable,
    AppInput,
    AppSearchBar,
    BrandLoader,
    PageContainer,
    SectionCard,
} from '../../components/shared/index.js';
import {
    IconCheckCircle,
    IconRefresh,
    IconSearch,
    IconShield,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

import './WhatsAppBusiness.css';

const WEBHOOK_PATH = '/api/integrations/whatsapp/webhook';
const suggestedWebhookCallbackUrl = () => {
    try {
        const apiBase = new URL(import.meta.env.VITE_API_BASE_URL || '/api', window.location.origin);
        return `${apiBase.origin}${WEBHOOK_PATH}`;
    } catch {
        return '';
    }
};

const EMPTY_FORM = {
    businessPortfolioId: '',
    wabaId: '',
    phoneNumberId: '',
    metaAppId: '',
    appSecret: '',
    accessToken: '',
    verifyToken: '',
    webhookCallbackUrl: '',
};

const STATUS_LABELS = {
    draft: 'Saved - validation required',
    validated: 'Validated',
    subscribed: 'WABA subscribed',
    error: 'Needs attention',
};

const dateTime = (value) => value
    ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
    : 'Not yet';

const validationErrors = (form, connection) => {
    const errors = {};
    const requireNumeric = (key, label, optional = false) => {
        const value = String(form[key] || '').trim();
        if (!value && optional) return;
        if (!value) errors[key] = `${label} is required.`;
        else if (!/^\d{5,32}$/.test(value)) errors[key] = `${label} must contain digits only.`;
    };
    requireNumeric('businessPortfolioId', 'Business Portfolio ID', true);
    requireNumeric('wabaId', 'WABA ID');
    requireNumeric('phoneNumberId', 'Phone Number ID');
    requireNumeric('metaAppId', 'Meta App ID');

    if (!form.appSecret && !connection?.hasAppSecret) errors.appSecret = 'App Secret is required.';
    if (!form.accessToken && !connection?.hasAccessToken) errors.accessToken = 'System User Access Token is required.';
    if (!form.verifyToken && !connection?.hasVerifyToken) errors.verifyToken = 'Webhook Verify Token is required.';
    if (form.appSecret && form.appSecret.trim().length < 16) errors.appSecret = 'App Secret looks incomplete.';
    if (form.accessToken && form.accessToken.trim().length < 20) errors.accessToken = 'Access Token looks incomplete.';
    if (form.verifyToken && form.verifyToken.trim().length < 16) {
        errors.verifyToken = 'Use at least 16 characters for the verify token.';
    } else if (form.verifyToken && form.verifyToken.trim().length > 512) {
        errors.verifyToken = 'Use no more than 512 characters for the verify token.';
    }
    const webhookCallbackUrl = String(form.webhookCallbackUrl || '').trim();
    if (!webhookCallbackUrl) errors.webhookCallbackUrl = 'Public Webhook Callback URL is required.';
    else if (webhookCallbackUrl.length > 2048) errors.webhookCallbackUrl = 'Callback URL is too long.';
    else {
        try {
            const callback = new URL(webhookCallbackUrl);
            const localHttp = callback.protocol === 'http:'
                && ['localhost', '127.0.0.1', '[::1]'].includes(callback.hostname);
            if (callback.protocol !== 'https:' && !localHttp) {
                errors.webhookCallbackUrl = 'Use an HTTPS callback URL.';
            } else if (callback.username || callback.password || callback.hash) {
                errors.webhookCallbackUrl = 'Remove embedded credentials and fragments from the URL.';
            }
        } catch {
            errors.webhookCallbackUrl = 'Enter a valid public callback URL.';
        }
    }
    return errors;
};

const StatusPill = ({ status }) => (
    <span className={`wab-status wab-status--${status || 'empty'}`}>
        <span className="wab-status__dot" aria-hidden />
        {STATUS_LABELS[status] || 'Not configured'}
    </span>
);

const ScopeNotice = () => (
    <aside className="wab-scope" aria-label="Official Groups API scope">
        <span className="wab-scope__icon"><IconShield size={18} /></span>
        <div>
            <strong>Official Meta Cloud Groups only</strong>
            <p>
                This page can inspect only groups exposed by Meta to the connected official
                WhatsApp Business Phone Number ID. It cannot scan personal WhatsApp,
                WhatsApp Web, or unrelated Business App groups. Eligibility is controlled by
                Meta, and the current official Groups API supports a maximum of 8 participants
                per group, so ordinary or larger WhatsApp groups will not appear here.
            </p>
        </div>
    </aside>
);

export const WhatsAppBusiness = () => {
    usePageHeaderSet({
        label: 'Organisation',
        title: 'WhatsApp Business',
        tag: 'Securely connect Meta Cloud API, verify the webhook and inspect eligible business groups.',
    });

    const overviewQ = useApiQuery(
        ['whatsapp-business', 'overview'],
        () => whatsappApi.overview(),
        { refetchInterval: 60_000 },
    );
    const overview = overviewQ.data;
    const connection = overview?.connection || null;
    const [form, setForm] = useState(EMPTY_FORM);
    const [dirty, setDirty] = useState(false);
    const [callbackDirty, setCallbackDirty] = useState(false);
    const [attempted, setAttempted] = useState(false);
    const [saving, setSaving] = useState(false);
    const [validating, setValidating] = useState(false);
    const [subscribing, setSubscribing] = useState(false);
    const [groupPage, setGroupPage] = useState(1);
    const [groupSearch, setGroupSearch] = useState('');
    const [debouncedGroupSearch, setDebouncedGroupSearch] = useState('');
    const [syncing, setSyncing] = useState(false);
    const [lookupNumber, setLookupNumber] = useState('');
    const [lookupBusy, setLookupBusy] = useState(false);
    const [lookupResult, setLookupResult] = useState(null);
    const [lookupError, setLookupError] = useState('');

    useEffect(() => {
        if (dirty) return;
        setForm((current) => ({
            ...current,
            businessPortfolioId: connection?.businessPortfolioId || '',
            wabaId: connection?.wabaId || '',
            phoneNumberId: connection?.phoneNumberId || '',
            metaAppId: connection?.metaAppId || '',
            appSecret: '',
            accessToken: '',
            verifyToken: '',
            webhookCallbackUrl: overview?.callbackUrl || suggestedWebhookCallbackUrl(),
        }));
    }, [connection, overview?.callbackUrl, dirty]);

    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedGroupSearch(groupSearch.trim());
            setGroupPage(1);
        }, 300);
        return () => clearTimeout(timer);
    }, [groupSearch]);

    const groupsQ = useApiQuery(
        ['whatsapp-business', 'groups', { page: groupPage, search: debouncedGroupSearch }],
        () => whatsappApi.groups({ page: groupPage, search: debouncedGroupSearch }),
        { enabled: Boolean(overview?.configured), refetchInterval: 60_000 },
    );
    const groups = groupsQ.data || { rows: [], page: 1, pageCount: 1, total: 0 };
    const errors = useMemo(() => validationErrors(form, connection), [form, connection]);
    const shownErrors = attempted ? errors : {};

    const update = (key) => (value) => {
        setForm((current) => ({ ...current, [key]: value }));
        setDirty(true);
    };

    const updateCallback = (value) => {
        setForm((current) => ({ ...current, webhookCallbackUrl: value }));
        setCallbackDirty(true);
        setDirty(true);
    };

    const refetchAll = async () => {
        await queryClient.invalidateQueries({ queryKey: ['whatsapp-business'] });
        await overviewQ.refetch();
        if (overview?.configured) await groupsQ.refetch();
    };

    const save = async (event) => {
        event.preventDefault();
        setAttempted(true);
        if (Object.keys(errors).length) {
            toast.error('Check the highlighted WhatsApp settings.');
            return;
        }
        setSaving(true);
        try {
            const callbackPayload = overview?.callbackUrlSource === 'environment' && !callbackDirty
                ? {}
                : { webhookCallbackUrl: form.webhookCallbackUrl.trim() };
            const { webhookCallbackUrl: _callbackUrl, ...credentialFields } = form;
            const result = await whatsappApi.save({
                ...credentialFields,
                businessPortfolioId: form.businessPortfolioId.trim() || null,
                wabaId: form.wabaId.trim(),
                phoneNumberId: form.phoneNumberId.trim(),
                metaAppId: form.metaAppId.trim(),
                appSecret: form.appSecret.trim() || undefined,
                accessToken: form.accessToken.trim() || undefined,
                verifyToken: form.verifyToken.trim() || undefined,
                ...callbackPayload,
            });
            setForm((current) => ({ ...current, appSecret: '', accessToken: '', verifyToken: '' }));
            setDirty(false);
            setCallbackDirty(false);
            setAttempted(false);
            toast.success(result.message);
            await refetchAll();
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'WhatsApp settings could not be saved.'));
        } finally { setSaving(false); }
    };

    const runAction = async (kind) => {
        const isValidate = kind === 'validate';
        const setBusy = isValidate ? setValidating : setSubscribing;
        setBusy(true);
        try {
            const result = isValidate ? await whatsappApi.validate() : await whatsappApi.subscribe();
            toast.success(result.message);
            setDirty(false);
            await refetchAll();
        } catch (error) {
            toast.error(getApiErrorMessage(error, `WhatsApp ${kind} failed.`));
            await overviewQ.refetch();
        } finally { setBusy(false); }
    };

    const copyCallback = async () => {
        if (!overview?.callbackUrl) return;
        try {
            await navigator.clipboard.writeText(overview.callbackUrl);
            toast.success('Webhook callback URL copied.');
        } catch {
            toast.error('Could not copy automatically. Select and copy the URL.');
        }
    };

    const syncGroups = async () => {
        setSyncing(true);
        try {
            const result = await whatsappApi.syncGroups();
            toast[result.complete ? 'success' : 'error'](result.message);
            setLookupResult(null);
            await refetchAll();
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'WhatsApp groups could not be refreshed.'));
            await refetchAll();
        } finally { setSyncing(false); }
    };

    const lookup = async (event) => {
        event.preventDefault();
        if (!lookupNumber.trim()) {
            setLookupError('Enter a WhatsApp number first.');
            return;
        }
        setLookupBusy(true);
        setLookupError('');
        setLookupResult(null);
        try {
            setLookupResult(await whatsappApi.lookupNumber(lookupNumber.trim()));
        } catch (error) {
            setLookupError(getApiErrorMessage(error, 'Number lookup failed.'));
        } finally { setLookupBusy(false); }
    };

    const groupColumns = useMemo(() => [
        {
            key: 'subject',
            header: 'Group',
            render: (row) => (
                <span className="wab-group-name">
                    <strong>{row.subject || 'Unnamed group'}</strong>
                    <small>{row.groupId}</small>
                </span>
            ),
        },
        {
            key: 'participantCount',
            header: 'Participants',
            align: 'right',
            render: (row) => row.participantCount ?? 'Not set',
        },
        {
            key: 'participantsComplete',
            header: 'Lookup coverage',
            render: (row) => (
                <span className={`wab-coverage ${row.participantsComplete ? 'is-complete' : 'is-partial'}`}>
                    {row.participantsComplete ? 'Complete' : 'Inconclusive'}
                </span>
            ),
        },
        {
            key: 'lastSeenAt',
            header: 'Cache updated',
            render: (row) => dateTime(row.lastSeenAt),
        },
    ], []);

    if (overviewQ.loading) {
        return (
            <PageContainer className="wab-page">
                <div className="wab-page-state"><BrandLoader label="Loading WhatsApp Business settings..." /></div>
            </PageContainer>
        );
    }

    if (overviewQ.error) {
        return (
            <PageContainer className="wab-page">
                <div className="wab-page-state" role="alert">
                    <strong>WhatsApp Business settings could not be loaded.</strong>
                    <p>{overviewQ.error}</p>
                    <AppButton variant="secondary" onClick={() => overviewQ.refetch()}>Try again</AppButton>
                </div>
            </PageContainer>
        );
    }

    const status = connection?.status;
    const canValidate = Boolean(overview?.configured) && !dirty;
    const canSubscribe = status === 'validated' && Boolean(overview?.callbackConfigured) && !dirty;
    const canSyncGroups = status === 'subscribed';

    return (
        <PageContainer className="wab-page">
            <ScopeNotice />

            <section className="wab-summary" aria-label="WhatsApp connection status">
                <div>
                    <span className="wab-eyebrow">Connection status</span>
                    <StatusPill status={status} />
                </div>
                <dl className="wab-summary__facts">
                    <div><dt>Business</dt><dd>{connection?.verifiedBusinessName || 'Not verified'}</dd></div>
                    <div><dt>Phone</dt><dd>{connection?.displayPhoneNumber || 'Not verified'}</dd></div>
                    <div><dt>Graph API</dt><dd>{overview?.graphApiVersion || 'Not set'}</dd></div>
                    <div><dt>Last group sync</dt><dd>{dateTime(connection?.groupsLastSyncedAt)}</dd></div>
                </dl>
                {overviewQ.isFetching && <span className="wab-refreshing" role="status">Refreshing status...</span>}
            </section>

            <SectionCard
                id="whatsapp-credentials"
                title="Meta Cloud API Credentials"
                sub="Secrets are write-only and encrypted"
                defaultOpen={!overview?.configured || status !== 'subscribed'}
            >
                <form className="wab-form" onSubmit={save} noValidate>
                    <div className="wab-form__grid">
                        <AppInput
                            label="Business Portfolio ID"
                            value={form.businessPortfolioId}
                            onChange={update('businessPortfolioId')}
                            error={shownErrors.businessPortfolioId}
                            inputMode="numeric"
                            autoComplete="off"
                            hint="Optional portfolio-level Meta identifier."
                        />
                        <AppInput
                            label="WhatsApp Business Account (WABA) ID"
                            value={form.wabaId}
                            onChange={update('wabaId')}
                            error={shownErrors.wabaId}
                            inputMode="numeric"
                            autoComplete="off"
                            required
                        />
                        <AppInput
                            label="Phone Number ID"
                            value={form.phoneNumberId}
                            onChange={update('phoneNumberId')}
                            error={shownErrors.phoneNumberId}
                            inputMode="numeric"
                            autoComplete="off"
                            required
                        />
                        <AppInput
                            label="Meta App ID"
                            value={form.metaAppId}
                            onChange={update('metaAppId')}
                            error={shownErrors.metaAppId}
                            inputMode="numeric"
                            autoComplete="off"
                            required
                        />
                        <AppInput
                            label="App Secret"
                            type="password"
                            value={form.appSecret}
                            onChange={update('appSecret')}
                            error={shownErrors.appSecret}
                            autoComplete="new-password"
                            placeholder={connection?.appSecretMasked || 'Paste App Secret'}
                            hint={connection?.hasAppSecret ? 'Leave blank to keep the encrypted secret.' : 'Required for webhook signature verification.'}
                            required={!connection?.hasAppSecret}
                        />
                        <AppInput
                            label="System User Access Token"
                            type="password"
                            value={form.accessToken}
                            onChange={update('accessToken')}
                            error={shownErrors.accessToken}
                            autoComplete="new-password"
                            placeholder={connection?.accessTokenMasked || 'Paste permanent token'}
                            hint={connection?.hasAccessToken ? 'Leave blank to keep the encrypted token.' : 'Use a Meta System User token with WhatsApp permissions.'}
                            required={!connection?.hasAccessToken}
                        />
                        <AppInput
                            label="Webhook Verify Token"
                            type="password"
                            value={form.verifyToken}
                            onChange={update('verifyToken')}
                            error={shownErrors.verifyToken}
                            autoComplete="new-password"
                            minLength={16}
                            maxLength={512}
                            placeholder={connection?.hasVerifyToken ? 'Saved securely - enter only to rotate' : 'Create a private verify token'}
                            hint="Create any private 16–512 character value and use that exact value in Meta and your webhook workflow."
                            required={!connection?.hasVerifyToken}
                        />
                        <AppInput
                            label="Public Webhook Callback URL"
                            type="url"
                            value={form.webhookCallbackUrl}
                            onChange={updateCallback}
                            error={shownErrors.webhookCallbackUrl}
                            autoComplete="url"
                            maxLength={2048}
                            placeholder="https://automation.example.com/webhook/whatsapp"
                            hint="Any public HTTPS endpoint is allowed, including n8n, Make, or this ERP."
                            required
                        />
                    </div>
                    <div className="wab-security-note">
                        <IconShield size={16} />
                        <span>Saved secrets are never returned to this browser. A blank secret field keeps the existing encrypted value.</span>
                    </div>
                    <div className="wab-actions">
                        <AppButton type="submit" loading={saving}>Save settings</AppButton>
                        <AppButton
                            variant="secondary"
                            onClick={() => runAction('validate')}
                            loading={validating}
                            disabled={!canValidate || saving || subscribing}
                            icon={<IconCheckCircle size={15} />}
                        >
                            Validate with Meta
                        </AppButton>
                    </div>
                </form>
            </SectionCard>

            <SectionCard
                id="whatsapp-webhook"
                title="Webhook Connection"
                sub="Save above, then copy into Meta"
            >
                <div className="wab-webhook">
                    <ol className="wab-steps">
                        <li>Enter any public HTTPS callback URL, such as your n8n production webhook, and save settings.</li>
                        <li>Copy the saved callback URL below into the Meta App webhook configuration.</li>
                        <li>Configure that endpoint to answer Meta's verification challenge with the exact Verify Token saved above.</li>
                        <li>After validation succeeds, subscribe this ERP app to the WABA.</li>
                    </ol>
                    {overview?.callbackConfigured ? (
                        <div className="wab-copy-row">
                            <AppInput
                                label="Saved callback URL"
                                value={overview.callbackUrl}
                                readOnly
                                className="wab-copy-row__input"
                            />
                            <AppButton variant="secondary" onClick={copyCallback}>Copy URL</AppButton>
                        </div>
                    ) : (
                        <div className="wab-inline-state is-warning" role="alert">
                            Enter and save the Public Webhook Callback URL in the credentials section above.
                        </div>
                    )}
                    <div className="wab-actions">
                        <AppButton
                            onClick={() => runAction('subscribe')}
                            loading={subscribing}
                            disabled={!canSubscribe || validating}
                            icon={<IconCheckCircle size={15} />}
                        >
                            Subscribe app to WABA
                        </AppButton>
                        <span className="wab-action-hint">
                            {status === 'subscribed'
                                ? `Subscribed ${dateTime(connection?.subscribedAt)}`
                                : 'This action is intentionally separate from validation.'}
                        </span>
                    </div>
                </div>
            </SectionCard>

            <SectionCard
                id="whatsapp-number-lookup"
                title="Number to Group Lookup"
                sub="Admin-only cached participant check"
            >
                <div className="wab-lookup">
                    <form className="wab-lookup__form" onSubmit={lookup}>
                        <AppInput
                            label="Customer WhatsApp number"
                            value={lookupNumber}
                            onChange={(value) => { setLookupNumber(value); setLookupError(''); }}
                            error={lookupError}
                            inputMode="tel"
                            autoComplete="tel"
                            placeholder="919876543210"
                            hint="Include country code. A 10-digit Indian mobile number automatically uses +91."
                            className="wab-lookup__input"
                        />
                        <AppButton
                            type="submit"
                            loading={lookupBusy}
                            disabled={!canSyncGroups}
                            icon={<IconSearch size={15} />}
                        >
                            Find groups
                        </AppButton>
                    </form>

                    {!canSyncGroups && (
                        <div className="wab-inline-state is-muted">
                            Complete validation and WABA subscription before using official Groups lookup.
                        </div>
                    )}

                    {lookupResult && (
                        <div className={`wab-lookup-result ${lookupResult.conclusive ? 'is-complete' : 'is-inconclusive'}`} role="status">
                            <div className="wab-lookup-result__head">
                                <strong>{lookupResult.message}</strong>
                                <span>{lookupResult.number}</span>
                            </div>
                            {lookupResult.assumedCountryCode && <p>India country code +91 was applied automatically.</p>}
                            {!lookupResult.conclusive && (
                                <p>Refresh groups before treating either a match or no-match as final.</p>
                            )}
                            {lookupResult.matches.length > 0 && (
                                <ul className="wab-match-list">
                                    {lookupResult.matches.map((match) => (
                                        <li key={match.groupId}>
                                            <span><strong>{match.subject || 'Unnamed group'}</strong><small>{match.groupId}</small></span>
                                            <span>{match.participantCount ?? 'Participant count not set'}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )}
                </div>
            </SectionCard>

            <SectionCard
                id="whatsapp-groups-cache"
                title="Cloud Groups Cache"
                sub="Fixed 15 records per page"
            >
                <div className="wab-groups-toolbar">
                    <AppSearchBar
                        value={groupSearch}
                        onChange={setGroupSearch}
                        placeholder="Search group name or ID"
                        ariaLabel="Search cached WhatsApp groups"
                    />
                    <AppButton
                        variant="secondary"
                        onClick={syncGroups}
                        loading={syncing}
                        disabled={!canSyncGroups}
                        icon={<IconRefresh size={15} />}
                    >
                        Refresh groups
                    </AppButton>
                </div>

                {overview?.lastGroupSync?.status === 'partial' && (
                    <div className="wab-inline-state is-warning" role="status">
                        The last sync was partial. Participant absence remains inconclusive until a complete refresh succeeds.
                    </div>
                )}

                <AppDataTable
                    caption="Official WhatsApp Cloud groups"
                    columns={groupColumns}
                    rows={groups.rows || []}
                    loading={groupsQ.loading}
                    refreshing={groupsQ.isFetching || syncing}
                    error={groupsQ.error}
                    onRetry={() => groupsQ.refetch()}
                    emptyTitle={overview?.lastGroupSync ? 'No eligible groups found' : 'Groups have not been synced'}
                    emptyMessage="Only official Cloud Groups visible to this Phone Number ID appear here."
                    getRowId={(row) => row.groupId}
                    minRows={5}
                    mobileCard={(row) => ({
                        title: row.subject || 'Unnamed group',
                        meta: row.groupId,
                        fields: [
                            { key: 'participants', label: 'Participants', value: row.participantCount ?? 'Not set' },
                            { key: 'coverage', label: 'Lookup coverage', value: row.participantsComplete ? 'Complete' : 'Inconclusive' },
                            { key: 'updated', label: 'Cache updated', value: dateTime(row.lastSeenAt) },
                        ],
                    })}
                    pagination={{
                        page: groups.page || 1,
                        pageCount: groups.pageCount || 1,
                        totalRecords: groups.total || 0,
                        onChange: setGroupPage,
                        loading: groupsQ.isFetching || syncing,
                    }}
                />
            </SectionCard>
        </PageContainer>
    );
};

export default WhatsAppBusiness;
