/* WhatsApp Business — Meta Cloud API credentials, webhook connection, the
 * official Cloud group cache and the admin number lookup.
 *
 * States (AGENTS rules 8, 12; STATE_PATTERNS):
 *   • First load renders a layout-matched skeleton (summary facts plus the
 *     credentials grid), not a full-page spinner.
 *   • The groups query stays disabled until the account is configured, and a
 *     disabled TanStack query never leaves isPending — so every loading flag
 *     it feeds (table loading, refreshing, pager) is guarded by `configured`.
 *     Without that guard an unconfigured account shows skeleton rows forever
 *     and the real "WhatsApp is not connected" copy is never reached.
 *   • Save, validate, subscribe and group-refresh failures stay on screen as a
 *     focused role="alert" next to the action that failed, so the reason
 *     survives longer than a toast and the typed values are kept.
 *   • A failed background status refresh keeps the last loaded facts visible
 *     and says when they were last checked, in IST.
 *   • Unsaved IDs and the callback URL are guarded on reload and on in-app
 *     navigation. Secrets are never persisted — not to storage, not across a
 *     discarded navigation.
 * Times render in Asia/Kolkata and carry an explicit IST label.
 * Styles: WhatsAppBusiness.css.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { whatsappApi } from '../../api/whatsapp.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    AppButton,
    AppDataTable,
    AppInput,
    AppSearchBar,
    PageContainer,
    SectionCard,
} from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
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

const SECRET_FIELDS = ['appSecret', 'accessToken', 'verifyToken'];

/* Focus order for an invalid save: the required Meta identity first, then the
 * secrets, then the callback URL. The optional Business Portfolio ID is last
 * so a stray non-numeric value there is still reachable, never skipped. */
const FOCUS_ORDER = [
    'wabaId',
    'phoneNumberId',
    'metaAppId',
    'appSecret',
    'accessToken',
    'verifyToken',
    'webhookCallbackUrl',
    'businessPortfolioId',
];

const STATUS_LABELS = {
    draft: 'Saved - validation required',
    validated: 'Validated',
    subscribed: 'WABA subscribed',
    error: 'Needs attention',
};

/* Showroom operations read these times in IST regardless of the device clock,
 * so the zone is pinned and the label is explicit. */
const IST_DATE_TIME = new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
});
const IST_CLOCK = new Intl.DateTimeFormat('en-IN', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata',
});

const parsed = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
};

const dateTime = (value) => {
    const date = parsed(value);
    return date ? `${IST_DATE_TIME.format(date)} IST` : 'Not yet';
};

const clockTime = (value) => {
    const date = parsed(value);
    return date ? `${IST_CLOCK.format(date)} IST` : '';
};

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
    if (!String(form.verifyToken || '').trim() && !connection?.hasVerifyToken) {
        errors.verifyToken = 'Webhook Verify Token is required.';
    }
    if (form.appSecret && form.appSecret.trim().length < 16) errors.appSecret = 'App Secret looks incomplete.';
    if (form.accessToken && form.accessToken.trim().length < 20) errors.accessToken = 'Access Token looks incomplete.';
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

const firstInvalidField = (errors) => FOCUS_ORDER.find((key) => errors[key]) || null;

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

/* Layout-matched first-load placeholder: the scope notice, the four summary
 * facts and the eight credential fields, in the positions they will occupy. */
const SettingsSkeleton = () => (
    <div className="wab-skeleton" aria-hidden="true">
        <span className="wab-skeleton__scope" />
        <div className="wab-skeleton__summary">
            {Array.from({ length: 4 }, (_, index) => (
                <span className="wab-skeleton__fact" key={index} />
            ))}
        </div>
        <div className="wab-skeleton__grid">
            {Array.from({ length: 8 }, (_, index) => (
                <span className="wab-skeleton__field" key={index} />
            ))}
        </div>
    </div>
);

export const WhatsAppBusiness = () => {
    usePageHeaderSet({
        label: 'Organisation',
        title: 'WhatsApp Business',
        tag: 'Securely connect Meta Cloud API, verify the webhook and inspect eligible business groups.',
    });

    const navigate = useNavigate();
    const overviewQ = useApiQuery(
        ['whatsapp-business', 'overview'],
        () => whatsappApi.overview(),
        { refetchInterval: 60_000 },
    );
    const overview = overviewQ.data;
    const connection = overview?.connection || null;
    const configured = Boolean(overview?.configured);
    const [form, setForm] = useState(EMPTY_FORM);
    const [dirty, setDirty] = useState(false);
    const [callbackDirty, setCallbackDirty] = useState(false);
    const [attempted, setAttempted] = useState(false);
    const [saving, setSaving] = useState(false);
    const [validating, setValidating] = useState(false);
    const [subscribing, setSubscribing] = useState(false);
    const [formFailure, setFormFailure] = useState('');
    const [actionFailure, setActionFailure] = useState(null);
    const [pendingNavigation, setPendingNavigation] = useState('');
    const [groupPage, setGroupPage] = useState(1);
    const [groupSearch, setGroupSearch] = useState('');
    const [debouncedGroupSearch, setDebouncedGroupSearch] = useState('');
    const [syncing, setSyncing] = useState(false);
    const [lookupNumber, setLookupNumber] = useState('');
    const lookupInputRef = useRef(null);
    const [lookupBusy, setLookupBusy] = useState(false);
    const [lookupResult, setLookupResult] = useState(null);
    const [lookupError, setLookupError] = useState('');

    const fieldNodes = useRef({});
    /* The credentials card's open state, controlled here so focusField can
       open it (U116). It starts as the card's old defaultOpen, taken once from
       the first loaded overview: open until the account is configured and
       subscribed. null = not loaded yet. */
    const [credentialsOpen, setCredentialsOpen] = useState(null);
    const credentialsDefaultOpen = !configured || connection?.status !== 'subscribed';
    useEffect(() => {
        if (overview && credentialsOpen === null) setCredentialsOpen(credentialsDefaultOpen);
    }, [overview, credentialsOpen, credentialsDefaultOpen]);
    const formFailureRef = useRef(null);
    const actionFailureRef = useRef(null);
    const focusFormFailure = useRef(false);

    /* One stable ref callback per field, so a re-render does not detach and
     * re-attach every input. */
    const fieldRef = useMemo(() => {
        const callbacks = {};
        return (key) => {
            if (!callbacks[key]) {
                callbacks[key] = (node) => {
                    if (node) fieldNodes.current[key] = node;
                    else delete fieldNodes.current[key];
                };
            }
            return callbacks[key];
        };
    }, []);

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

    /* Reload guard. Secrets are never written to storage, so an accepted
     * reload simply loses the typed values — which is what the prompt warns
     * about. */
    useEffect(() => {
        if (!dirty) return undefined;
        const unload = (event) => { event.preventDefault(); event.returnValue = ''; };
        window.addEventListener('beforeunload', unload);
        return () => window.removeEventListener('beforeunload', unload);
    }, [dirty]);

    /* In-app navigation guard. A capture-phase listener catches sidebar and
     * topbar links before the router sees the click; ConfirmDialog asks before
     * the edits are dropped; native browser confirms are forbidden here. */
    useEffect(() => {
        if (!dirty) return undefined;
        const onClick = (event) => {
            if (event.defaultPrevented || event.button !== 0) return;
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const anchor = event.target?.closest?.('a[href]');
            if (!anchor || anchor.hasAttribute('download')) return;
            if (anchor.target && anchor.target !== '_self') return;
            let destination;
            try { destination = new URL(anchor.href, window.location.href); } catch { return; }
            if (destination.origin !== window.location.origin) return;
            const to = `${destination.pathname}${destination.search}`;
            /* Same-page anchors (Skip to content) are not navigation. */
            if (to === `${window.location.pathname}${window.location.search}`) return;
            event.preventDefault();
            event.stopPropagation();
            setPendingNavigation(to);
        };
        document.addEventListener('click', onClick, true);
        return () => document.removeEventListener('click', onClick, true);
    }, [dirty]);

    useEffect(() => {
        if (formFailure && focusFormFailure.current) {
            focusFormFailure.current = false;
            formFailureRef.current?.focus();
        }
    }, [formFailure]);

    useEffect(() => {
        if (actionFailure) actionFailureRef.current?.focus();
    }, [actionFailure]);

    const groupsQ = useApiQuery(
        ['whatsapp-business', 'groups', { page: groupPage, search: debouncedGroupSearch }],
        () => whatsappApi.groups({ page: groupPage, search: debouncedGroupSearch }),
        { enabled: configured, refetchInterval: 60_000 },
    );
    const groups = groupsQ.data || { rows: [], page: 1, pageCount: 1, total: 0 };
    const errors = useMemo(() => validationErrors(form, connection), [form, connection]);
    const shownErrors = attempted ? errors : {};

    /* A disabled query stays pending forever, so no flag it feeds may reach
     * the table unguarded. */
    const groupsLoading = configured && groupsQ.loading;
    const groupsBusy = configured && (groupsQ.isFetching || syncing);

    const update = (key) => (value) => {
        setForm((current) => ({ ...current, [key]: value }));
        setDirty(true);
    };

    const updateCallback = (value) => {
        setForm((current) => ({ ...current, webhookCallbackUrl: value }));
        setCallbackDirty(true);
        setDirty(true);
    };

    const focusField = (key) => {
        /* Open the credentials card first; the field mounts on the next render. */
        setCredentialsOpen(true);
        const attempt = (remaining) => requestAnimationFrame(() => {
            const node = fieldNodes.current[key];
            if (node) node.focus();
            else if (remaining > 0) attempt(remaining - 1);
        });
        attempt(3);
    };

    const refetchAll = async () => {
        await queryClient.invalidateQueries({ queryKey: ['whatsapp-business'] });
        await overviewQ.refetch();
        if (configured) await groupsQ.refetch();
    };

    const save = async (event) => {
        event.preventDefault();
        setAttempted(true);
        setActionFailure(null);
        const invalid = firstInvalidField(errors);
        if (invalid) {
            focusFormFailure.current = false;
            setFormFailure('Check the highlighted WhatsApp settings. Nothing was sent to Meta.');
            focusField(invalid);
            return;
        }
        setFormFailure('');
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
            /* The form stays exactly as typed; the reason stays on screen and
             * takes focus so it is not missed. */
            focusFormFailure.current = true;
            setFormFailure(getApiErrorMessage(error, 'WhatsApp settings could not be saved.'));
        } finally { setSaving(false); }
    };

    const runAction = async (kind) => {
        const isValidate = kind === 'validate';
        const setBusy = isValidate ? setValidating : setSubscribing;
        setBusy(true);
        setActionFailure(null);
        try {
            const result = isValidate ? await whatsappApi.validate() : await whatsappApi.subscribe();
            toast.success(result.message);
            setDirty(false);
            await refetchAll();
        } catch (error) {
            setActionFailure({
                kind,
                message: getApiErrorMessage(error, `WhatsApp ${kind} failed.`),
            });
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
        setActionFailure(null);
        try {
            const result = await whatsappApi.syncGroups();
            if (result.complete) toast.success(result.message);
            else setActionFailure({ kind: 'sync', message: result.message });
            setLookupResult(null);
            await refetchAll();
        } catch (error) {
            setActionFailure({
                kind: 'sync',
                message: getApiErrorMessage(error, 'WhatsApp groups could not be refreshed.'),
            });
            await refetchAll();
        } finally { setSyncing(false); }
    };

    const lookup = async (event) => {
        event.preventDefault();
        if (lookupBusy) return;
        if (!lookupNumber.trim()) {
            setLookupError('Enter a WhatsApp number first.');
            lookupInputRef.current?.focus();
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

    const discardAndLeave = () => {
        const to = pendingNavigation;
        setPendingNavigation('');
        /* Secrets never survive a discarded edit. */
        setForm((current) => ({
            ...current,
            ...Object.fromEntries(SECRET_FIELDS.map((key) => [key, ''])),
        }));
        setDirty(false);
        setCallbackDirty(false);
        setAttempted(false);
        setFormFailure('');
        if (to) navigate(to);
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
            <PageContainer className="wab-page" aria-busy="true">
                <span className="sr-only" role="status">Loading WhatsApp Business settings</span>
                <SettingsSkeleton />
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
    const canValidate = configured && !dirty;
    const canSubscribe = status === 'validated' && Boolean(overview?.callbackConfigured) && !dirty;
    const canSyncGroups = status === 'subscribed';
    const lastChecked = clockTime(overviewQ.updatedAt);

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
                {overviewQ.backgroundError ? (
                    <div className="wab-stale" role="status">
                        <span>
                            {lastChecked
                                ? `Status refresh failed · last checked ${lastChecked}`
                                : 'Status refresh failed · showing the last loaded status'}
                        </span>
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconRefresh size={13} />}
                            loading={overviewQ.isFetching}
                            onClick={() => overviewQ.refetch()}
                        >
                            Retry
                        </AppButton>
                    </div>
                ) : overviewQ.isFetching && (
                    <span className="wab-refreshing" role="status">Refreshing status...</span>
                )}
            </section>

            <SectionCard
                id="whatsapp-credentials"
                title="Meta Cloud API Credentials"
                sub="Secrets are write-only and encrypted"
                open={credentialsOpen ?? credentialsDefaultOpen}
                onOpenChange={setCredentialsOpen}
            >
                <form className="wab-form" onSubmit={save} noValidate>
                    <div className="wab-form__grid">
                        <AppInput
                            ref={fieldRef('businessPortfolioId')}
                            label="Business Portfolio ID"
                            value={form.businessPortfolioId}
                            onChange={update('businessPortfolioId')}
                            error={shownErrors.businessPortfolioId}
                            inputMode="numeric"
                            autoComplete="off"
                            hint="Optional portfolio-level Meta identifier."
                        />
                        <AppInput
                            ref={fieldRef('wabaId')}
                            label="WhatsApp Business Account (WABA) ID"
                            value={form.wabaId}
                            onChange={update('wabaId')}
                            error={shownErrors.wabaId}
                            inputMode="numeric"
                            autoComplete="off"
                            required
                        />
                        <AppInput
                            ref={fieldRef('phoneNumberId')}
                            label="Phone Number ID"
                            value={form.phoneNumberId}
                            onChange={update('phoneNumberId')}
                            error={shownErrors.phoneNumberId}
                            inputMode="numeric"
                            autoComplete="off"
                            required
                        />
                        <AppInput
                            ref={fieldRef('metaAppId')}
                            label="Meta App ID"
                            value={form.metaAppId}
                            onChange={update('metaAppId')}
                            error={shownErrors.metaAppId}
                            inputMode="numeric"
                            autoComplete="off"
                            required
                        />
                        <AppInput
                            ref={fieldRef('appSecret')}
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
                            ref={fieldRef('accessToken')}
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
                            ref={fieldRef('verifyToken')}
                            label="Webhook Verify Token"
                            type="password"
                            value={form.verifyToken}
                            onChange={update('verifyToken')}
                            error={shownErrors.verifyToken}
                            autoComplete="new-password"
                            placeholder={connection?.hasVerifyToken ? 'Saved securely - enter only to rotate' : 'Create a private verify token'}
                            hint="Use any non-empty private value and enter that exact value in Meta and your webhook workflow."
                            required={!connection?.hasVerifyToken}
                        />
                        <AppInput
                            ref={fieldRef('webhookCallbackUrl')}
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
                    {formFailure && (
                        <p className="wab-failure" role="alert" tabIndex={-1} ref={formFailureRef}>
                            {formFailure}
                        </p>
                    )}
                    {actionFailure?.kind === 'validate' && (
                        <p className="wab-failure" role="alert" tabIndex={-1} ref={actionFailureRef}>
                            {actionFailure.message}
                        </p>
                    )}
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
                    {actionFailure?.kind === 'subscribe' && (
                        <p className="wab-failure" role="alert" tabIndex={-1} ref={actionFailureRef}>
                            {actionFailure.message}
                        </p>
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
                    <form className="wab-lookup__form" onSubmit={lookup} noValidate>
                        <AppInput
                            ref={lookupInputRef}
                            label="Customer WhatsApp number"
                            value={lookupNumber}
                            onChange={(value) => { setLookupNumber(value); setLookupError(''); }}
                            error={lookupError}
                            disabled={lookupBusy}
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
                sub="Official Cloud groups visible to this number"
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

                {actionFailure?.kind === 'sync' && (
                    <p className="wab-failure" role="alert" tabIndex={-1} ref={actionFailureRef}>
                        {actionFailure.message}
                    </p>
                )}

                <AppDataTable
                    caption="Official WhatsApp Cloud groups"
                    columns={groupColumns}
                    rows={groups.rows || []}
                    loading={groupsLoading}
                    refreshing={groupsBusy}
                    error={configured ? groupsQ.error : null}
                    onRetry={() => groupsQ.refetch()}
                    emptyTitle={!configured
                        ? 'WhatsApp is not connected'
                        : overview?.lastGroupSync ? 'No eligible groups found' : 'Groups have not been synced'}
                    emptyMessage={!configured
                        ? 'Save and validate Meta Cloud API credentials above to load official groups.'
                        : 'Only official Cloud Groups visible to this Phone Number ID appear here.'}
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
                        loading: groupsBusy,
                    }}
                />
            </SectionCard>

            <ConfirmDialog
                open={Boolean(pendingNavigation)}
                title="Discard unsaved WhatsApp settings?"
                message="Your unsaved IDs and callback URL will be discarded. Secrets are never stored in this browser and must be entered again."
                confirmLabel="Discard and leave"
                cancelLabel="Keep editing"
                tone="warning"
                onConfirm={discardAndLeave}
                onCancel={() => setPendingNavigation('')}
            />
        </PageContainer>
    );
};

export default WhatsAppBusiness;
