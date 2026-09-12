import { useEffect, useRef, useState } from 'react';
import { AppButton } from '../shared/AppButton.jsx';
import { AppTextarea } from '../shared/AppTextarea.jsx';
import { AppPagination } from '../shared/AppPagination.jsx';
import { AppDropdown } from '../shared/AppDropdown.jsx';
import { aiApi } from '../../api/ai.js';
import { AsyncContentRegion } from '../ui/AsyncContentRegion.jsx';
import { ConfirmDialog } from '../ui/ConfirmDialog.jsx';
import { FormDrawer } from '../ui/FormDrawer.jsx';
import {
    IconArrowL, IconArrowR, IconBookOpen, IconClock, IconInfo,
    IconMessage, IconPlus, IconSend, IconShield, IconTarget, IconTrash,
} from '../ui/Icons.jsx';
import { useAiAssistant } from '../../context/AiAssistantContext.jsx';
import './ai-assistant.css';

const dateFormatter = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });
const timeFormatter = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });
const fullDateFormatter = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const numberFormatter = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const moneyFormatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const compactMoneyFormatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', notation: 'compact', maximumFractionDigits: 2 });
const QUESTION_LIMIT = 2000;

const formatDate = (value, formatter = dateFormatter) => {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime()) ? formatter.format(date) : '';
};
const visibleText = (value) => typeof value === 'string' ? value
    : typeof value === 'number' ? numberFormatter.format(value) : '';
const entries = (value) => Array.isArray(value) ? value : [];
const finiteNumber = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));

function MetricValue({ value, unit = 'INR', empty = 'No data' }) {
    if (!finiteNumber(value)) return <span className="ai-chat-metric-empty">{empty}</span>;
    const full = unit === 'INR' ? moneyFormatter.format(Number(value))
        : `${numberFormatter.format(Number(value))}${unit === '%' ? '%' : unit === 'days' ? ' calendar days' : unit === 'bills' ? ' bills' : ''}`;
    return <span title={full} aria-label={full}>
        {unit === 'INR' ? compactMoneyFormatter.format(Number(value)) : full}
    </span>;
}

const CALCULATION_STATUS = {
    ready: 'Daily sales scenario', achieved: 'Target achieved', no_target: 'Target not set',
    ratio_target: 'Category mix target', incomplete_evidence: 'Data is incomplete',
    future_period: 'Future period', period_closed: 'Period closed', unavailable: 'Calculation unavailable',
};
const COVERAGE_STATUS = {
    not_trading: 'Registered, not yet trading', pre_opening: 'Before the showroom opened',
    source_stale: 'Source data is out of date',
    source_incomplete: 'Source data is incomplete', covered_zero: 'Verified zero', covered: 'Verified report data',
};

/** Only text and a small emphasis subset are rendered. Model HTML, images,
 * scripts and unsolicited links never become active document content. */
const InlineText = ({ text }) => String(text || '').split(/(\*\*[^*\n]+\*\*)/g).map((part, index) => (
    part.startsWith('**') && part.endsWith('**')
        ? <strong key={index}>{part.slice(2, -2)}</strong> : part
));

const ChatSkeleton = () => (
    <div className="ai-chat-skeleton" aria-hidden="true">
        <span className="sk-cell ai-chat-skeleton__short" />
        <span className="sk-cell" />
        <span className="sk-cell" />
    </div>
);

function ScopeSummary({ page }) {
    if (!page) return null;
    const filters = page.filters || {};
    const month = /^\d{4}-\d{2}$/.test(filters.month || '')
        ? new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric' })
            .format(new Date(`${filters.month}-01T12:00:00`)) : '';
    const scope = filters.tab === 'rsos' ? 'RSOs' : filters.tab === 'showrooms' ? 'Showrooms' : '';
    return (
        <div className="ai-chat-scope">
            <span className="ai-chat-scope__icon" aria-hidden="true">
                {page.mode === 'live' ? <IconTarget /> : <IconBookOpen />}
            </span>
            <div className="ai-chat-scope__text">
                <span className="ai-chat-eyebrow">CURRENT PAGE</span>
                <strong title={page.title}>{page.title}</strong>
                <span className="ai-chat-scope__detail">
                    {[month, scope, filters.selectedEntity ? 'Selected record' : 'Your permitted scope'].filter(Boolean).join(' · ')}
                </span>
                {filters.search && <span className="ai-chat-scope__search" title={filters.search}>Search: {filters.search}</span>}
            </div>
            <span className="ai-chat-mode">{page.mode === 'live' ? 'Report insights' : 'Page help'}</span>
        </div>
    );
}

function Evidence({ message }) {
    const evidenceIds = new Set(entries(message.answer?.evidenceIds));
    const calculationIds = new Set(entries(message.answer?.calculationIds));
    const evidence = entries(message.evidence).filter((entry) => evidenceIds.has(entry.id));
    const calculations = entries(message.calculations).filter((entry) => calculationIds.has(entry.id));
    const limitations = entries(message.limitations || message.answer?.limitations);
    if (!evidence.length && !calculations.length && !limitations.length) return null;
    return (
        <details className="ai-chat-evidence">
            <summary><IconInfo aria-hidden="true" /> Sources & calculations</summary>
            <div className="ai-chat-evidence__body">
                {evidence.length > 0 && <section aria-label="Answer sources">
                    <h4>Based on</h4>
                    <div className="ai-chat-source-list">{evidence.map((entry) => {
                        const metric = entry.metric;
                        const at = formatDate(metric?.sourceSyncedAt, fullDateFormatter);
                        return <div key={entry.id} className="ai-chat-source">
                            <strong>{entry.label || 'Current report'}</strong>
                            {metric ? <>
                                <span className="ai-chat-source__status">{COVERAGE_STATUS[metric.status] || 'Report data'}</span>
                                {entry.month && <span>Report month: {entry.month}</span>}
                                <dl className="ai-chat-metrics">
                                    <div><dt>Target</dt><dd><MetricValue value={metric.target} empty={metric.targetStatus === 'not_set' ? 'Not set' : 'Awaiting data'} /></dd></div>
                                    <div><dt>Actual</dt><dd><MetricValue value={metric.actual} /></dd></div>
                                    <div><dt>Achievement</dt><dd><MetricValue value={metric.achievementPct} unit="%" empty="Not available" /></dd></div>
                                    {metric.configuredRatio != null && <div><dt>Target mix</dt><dd><MetricValue value={metric.configuredRatio} unit="%" /></dd></div>}
                                    {metric.actualRatio != null && <div><dt>Actual mix</dt><dd><MetricValue value={metric.actualRatio} unit="%" /></dd></div>}
                                </dl>
                                <span className="ai-chat-source__time">{at ? `Source synced ${at}` : 'Source sync time is unavailable'}</span>
                            </> : <span>Approved instructions for this page.</span>}
                        </div>;
                    })}</div>
                </section>}
                {calculations.length > 0 && <section aria-label="Answer calculations">
                    <h4>Calculation</h4>
                    <div className="ai-chat-source-list">{calculations.map((entry) => <div className="ai-chat-source" key={entry.id}>
                        <strong>{evidence.find((source) => source.id === entry.evidenceId)?.label || entry.entity?.label || 'Target effort'}</strong>
                        <span className="ai-chat-source__status">{CALCULATION_STATUS[entry.status] || 'Calculation unavailable'}</span>
                        <dl className="ai-chat-metrics">
                            <div><dt>Remaining target</dt><dd><MetricValue value={entry.remaining} empty="Not available" /></dd></div>
                            <div><dt>Time remaining</dt><dd><MetricValue value={entry.remainingDays} unit="days" empty="Not available" /></dd></div>
                            <div><dt>Required per day</dt><dd><MetricValue value={entry.dailySales} empty="Not available" /></dd></div>
                            {entry.dailyBills != null && <div><dt>Bills per day</dt><dd><MetricValue value={entry.dailyBills} unit="bills" /></dd></div>}
                        </dl>
                        {entry.status === 'ready' && <p className="ai-chat-formula">Remaining target ÷ remaining calendar days, rounded up to the next paisa.</p>}
                        {entries(entry.assumptions).length > 0 && <ul>{entry.assumptions.map((assumption, index) => <li key={index}>{visibleText(assumption)}</li>)}</ul>}
                    </div>)}</div>
                </section>}
                {limitations.length > 0 && <section aria-label="Data limitations">
                    <h4>Keep in mind</h4>
                    <ul>{limitations.map((entry, index) => <li key={index}>
                        {visibleText(entry) || visibleText(entry.message || entry.description)}
                    </li>)}</ul>
                </section>}
            </div>
        </details>
    );
}

function ChatMessage({ message, failed }) {
    const own = message.role === 'user';
    const structured = !own && typeof message.answer?.summary === 'string';
    const text = structured ? message.answer.summary : visibleText(message.content);
    return (
        <article className={`ai-chat-message ${own ? 'ai-chat-message--user' : 'ai-chat-message--assistant'}`}>
            <div className="ai-chat-message__meta">
                <span>{own ? 'You' : 'Sunaar AI'}</span>
                {message.createdAt && <time dateTime={message.createdAt} title={formatDate(message.createdAt, fullDateFormatter)}>
                    {formatDate(message.createdAt, timeFormatter)}
                </time>}
                {message.pending && <span>{failed ? 'Reply not received' : 'Sending'}</span>}
            </div>
            <div className="ai-chat-message__text">
                {text.split(/\n\s*\n/).filter(Boolean).map((paragraph, index) => (
                    <p key={index}><InlineText text={paragraph} /></p>
                ))}
                {structured && entries(message.answer.steps).length > 0 && <ol className="ai-chat-steps">
                    {message.answer.steps.map((step, index) => <li key={index}><InlineText text={visibleText(step)} /></li>)}
                </ol>}
                {structured && message.answer.encouragement && <p className="ai-chat-encouragement"><InlineText text={message.answer.encouragement} /></p>}
            </div>
            {!own && <Evidence message={message} />}
        </article>
    );
}

/* Super Admin only. The model list is fetched live from the provider by the
   server, so a newly released Gemini model appears here without a redeploy.
   Only model ids cross the network; the API key never leaves the backend. */
function ModelSelector({ status, onChanged }) {
    const [state, setState] = useState({ loading: false, models: [], error: '', saving: false, saved: false });
    const [choice, setChoice] = useState(status.data?.model || '');
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

    const load = async ({ refresh = false } = {}) => {
        setState((prev) => ({ ...prev, loading: true, error: '', saved: false }));
        try {
            const data = await aiApi.models({ refresh });
            if (!mounted.current) return;
            setState((prev) => ({ ...prev, loading: false, models: data.models || [] }));
            setChoice((prev) => prev || data.selected || '');
        } catch (error) {
            if (!mounted.current) return;
            setState((prev) => ({ ...prev, loading: false,
                error: error?.response?.data?.message || 'The model list could not be loaded.' }));
        }
    };
    useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

    const save = async () => {
        if (!choice || choice === status.data?.model) return;
        setState((prev) => ({ ...prev, saving: true, error: '', saved: false }));
        try {
            await aiApi.setModel(choice);
            if (!mounted.current) return;
            setState((prev) => ({ ...prev, saving: false, saved: true }));
            onChanged?.();
        } catch (error) {
            if (!mounted.current) return;
            setState((prev) => ({ ...prev, saving: false,
                error: error?.response?.data?.message || 'That model could not be saved.' }));
        }
    };

    const options = state.models.map((id) => ({ value: id, label: id }));
    const dirty = Boolean(choice) && choice !== status.data?.model;
    return <section className="ai-chat-model" aria-labelledby="ai-model-heading">
        <h5 id="ai-model-heading"><IconShield aria-hidden="true" /> Assistant model</h5>
        <p className="ai-chat-model__hint">
            Choose the Gemini model this workspace uses. New models appear here automatically.
            The API key stays on the server and is never shown.
        </p>
        <AppDropdown
            label="Gemini model" value={choice} options={options}
            onChange={(value) => { setChoice(typeof value === 'string' ? value : value?.value || ''); setState((prev) => ({ ...prev, saved: false })); }}
            placeholder={state.loading ? 'Loading models...' : 'Select a model'}
            disabled={state.loading || state.saving} allowClear={false}
            hint={status.data?.model ? `Active: ${status.data.model}${status.data.modelSource === 'environment' ? ' (from deployment settings)' : ''}` : 'No model is selected yet.'}
            error={state.error || undefined}
        />
        <div className="ai-chat-model__actions">
            <AppButton variant="primary" onClick={save} disabled={!dirty || state.saving || state.loading} loading={state.saving}>
                {state.saving ? 'Saving' : 'Use this model'}
            </AppButton>
            <AppButton variant="secondary" onClick={() => load({ refresh: true })} disabled={state.loading || state.saving}>
                Refresh list
            </AppButton>
        </div>
        <p aria-live="polite" className="ai-chat-model__status">
            {state.saved ? 'Model saved. New questions use it right away.' : ''}
        </p>
    </section>;
}

function AvailabilityState({ status, page, onRetry }) {
    let title = 'AI is being prepared';
    let text = 'Your administrator can connect Gemini to enable page-specific assistance.';
    let retry = true;
    if (status.error) {
        title = status.error.kind === 'denied' ? 'AI is not available for your role' : 'AI could not connect';
        text = status.error.message;
        retry = status.error.retryable;
    } else if (!page) {
        title = 'Help for this page is not available yet';
        text = 'Open an enabled report to ask about its data or workflow.';
        retry = false;
    } else if (!page.ready) {
        title = 'Waiting for this report';
        text = 'The report needs its current filters before a chat can start.';
        retry = false;
    } else if (status.data?.enabled === false) {
        title = 'AI is currently turned off';
        text = 'Your administrator can enable assistance for this workspace.';
    } else if (status.data?.configured && !status.data?.available) {
        title = 'AI is temporarily unavailable';
        text = 'Try again in a moment. Your report remains available.';
    }
    return <div className="ai-chat-state">
        <span className="ai-chat-state__icon" aria-hidden="true"><IconMessage /></span>
        <h4>{title}</h4>
        <p>{text}</p>
        {retry && <AppButton variant="secondary" onClick={onRetry}>Check again</AppButton>}
        {status.data?.canManageModel && <ModelSelector status={status} onChanged={onRetry} />}
    </div>;
}

function AssistantPanel({ assistant, openerRef }) {
    const { open, setOpen, page, status, workspace, loadHistory, loadConversation, loadStatus, newChat, sendMessage, deleteConversation, restoreLatest } = assistant;
    const [view, setView] = useState('chat');
    const [draft, setDraft] = useState('');
    const [fieldError, setFieldError] = useState('');
    const [deleteTarget, setDeleteTarget] = useState(null);
    const [conversationToRetry, setConversationToRetry] = useState(null);
    const [showLatest, setShowLatest] = useState(false);
    const composerRef = useRef(null);
    const panelHeadingRef = useRef(null);
    const scrollRef = useRef(null);
    const nearBottom = useRef(true);
    const mounted = useRef(true);
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const available = Boolean(status.data?.available && page?.ready && !workspace.accessDenied);
    const restoring = workspace.restoreStatus === 'loading';
    const working = workspace.sending || workspace.loadingConversation || workspace.deleting || restoring;
    const hasChat = Boolean(workspace.messages.length);
    const historyError = workspace.error?.operation === 'history';
    const questions = entries(page?.questions).filter((question) => typeof question === 'string').slice(0, 3);

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    useEffect(() => {
        if (workspace.accessDenied) { setDraft(''); setDeleteTarget(null); }
    }, [workspace.accessDenied]);

    // Resize only the assistant overlay when an on-screen keyboard changes
    // the visible viewport. The application shell keeps its scroll contract.
    useEffect(() => {
        if (!open || !window.visualViewport) return undefined;
        const viewport = window.visualViewport;
        const drawer = document.querySelector('.ai-assistant-drawer');
        if (!drawer) return undefined;
        const resize = () => {
            drawer.style.height = `${viewport.height}px`;
            drawer.style.top = `${viewport.offsetTop}px`;
        };
        resize();
        viewport.addEventListener('resize', resize);
        viewport.addEventListener('scroll', resize);
        return () => {
            viewport.removeEventListener('resize', resize);
            viewport.removeEventListener('scroll', resize);
            drawer.style.removeProperty('height');
            drawer.style.removeProperty('top');
        };
    }, [open]);

    const scrollToLatest = () => {
        const region = scrollRef.current;
        if (region) region.scrollTop = region.scrollHeight;
        nearBottom.current = true;
        setShowLatest(false);
    };
    useEffect(() => {
        if (!open || view !== 'chat') return;
        if (nearBottom.current) scrollToLatest();
        else setShowLatest(true);
    }, [open, view, workspace.messages, workspace.sending]);

    const showHistory = () => {
        setView('history');
        setDeleteTarget(null);
        if (!workspace.historyLoaded) void loadHistory(1);
    };
    const startNew = () => {
        if (!newChat()) return;
        setView('chat');
        setDraft('');
        setFieldError('');
        setConversationToRetry(null);
        nearBottom.current = true;
        requestAnimationFrame(() => composerRef.current?.focus());
    };
    const openChat = async (chat) => {
        setConversationToRetry(chat.id);
        setView('chat');
        nearBottom.current = true;
        setDraft('');
        setFieldError('');
        await loadConversation(chat.id);
    };
    const submit = async (question = draftRef.current, retry = false) => {
        const text = String(question || '').trim();
        if (!text) {
            setFieldError('Enter a question about this page.');
            composerRef.current?.focus();
            return;
        }
        if (text.length > QUESTION_LIMIT) {
            setFieldError(`Keep your question within ${numberFormatter.format(QUESTION_LIMIT)} characters.`);
            composerRef.current?.focus();
            return;
        }
        setFieldError('');
        setDraft(text);
        nearBottom.current = true;
        const success = await sendMessage(text, retry);
        if (success && mounted.current && draftRef.current.trim() === text) setDraft('');
    };
    const retry = () => {
        if (workspace.restoreStatus === 'error') {
            void restoreLatest();
        } else if (workspace.error?.operation === 'send' && workspace.failedRequest) {
            void submit(workspace.failedRequest.message, true);
        } else if (workspace.error?.operation === 'conversation' && conversationToRetry) {
            void loadConversation(conversationToRetry);
        } else void loadHistory(workspace.pagination.page || 1);
    };
    const removeChat = async () => {
        if (!deleteTarget) return;
        if (await deleteConversation(deleteTarget.id)) {
            if (mounted.current) setDeleteTarget(null);
        }
    };

    const composer = view === 'chat' && available ? (
        <form className="ai-chat-composer" noValidate onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <AppTextarea
                ref={composerRef}
                label="Your question"
                value={draft}
                onChange={(value) => { setDraft(value); if (fieldError) setFieldError(''); }}
                readOnly={working}
                rows={2}
                maxLength={QUESTION_LIMIT}
                error={fieldError}
                placeholder={page?.mode === 'live' ? 'Ask about targets, progress or the next step…' : 'Ask how to use this page…'}
                className="ai-chat-composer__field"
                onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                        event.preventDefault();
                        if (!working) void submit();
                    }
                }}
            />
            <div className="ai-chat-composer__actions">
                <span className="ai-chat-composer__hint">Hindi, Hinglish or English<span className="ai-chat-keyboard-hint"> · Shift + Enter for a new line</span></span>
                <AppButton type="submit" variant="primary" disabled={working || !draft.trim()}
                    icon={<IconSend />} aria-label={workspace.sending ? 'Waiting for AI reply' : 'Send question'}>
                    {workspace.sending ? 'Replying…' : 'Send'}
                </AppButton>
            </div>
            <p className="ai-chat-retention"><IconClock aria-hidden="true" /> Chats are automatically deleted after 7 days.</p>
        </form>
    ) : <p className="ai-chat-retention"><IconClock aria-hidden="true" /> Chats are automatically deleted after 7 days.</p>;

    return <>
        <FormDrawer
            open={open} title="Sunaar AI" sub="A clear next step, from the page you are on."
            onClose={() => { if (!workspace.deleting) setOpen(false); }}
            className="ai-assistant-drawer"
            initialFocusRef={composerRef} fallbackFocusRef={openerRef}
            footer={composer}
        >
            <div className="ai-chat-toolbar">
                <AppButton variant="ghost" size="sm" icon={view === 'history' ? <IconArrowL /> : <IconClock />}
                    onClick={view === 'history' ? () => setView('chat') : showHistory}
                    disabled={!page?.ready || status.loading || workspace.deleting || restoring || workspace.accessDenied}>
                    {view === 'history' ? 'Back to chat' : 'Recent chats'}
                </AppButton>
                <AppButton ref={panelHeadingRef} variant="ghost" size="sm" icon={<IconPlus />} onClick={startNew}
                    disabled={!page?.ready || working || workspace.accessDenied}>New chat</AppButton>
            </div>
            <ScopeSummary page={page} />
            <div className="ai-chat-scroll" ref={scrollRef} onScroll={() => {
                const region = scrollRef.current;
                if (!region) return;
                nearBottom.current = region.scrollHeight - region.scrollTop - region.clientHeight <= region.clientHeight / 5;
                if (nearBottom.current) setShowLatest(false);
            }}>
                {workspace.notice && <p className="ai-chat-notice" role="status">{workspace.notice}</p>}
                <AsyncContentRegion
                    className="ai-chat-region"
                    busy={status.loading || restoring || (view === 'history' ? workspace.loadingHistory : workspace.loadingConversation)}
                    ready={!status.loading && !restoring && !(view === 'history' ? workspace.loadingHistory && !workspace.historyLoaded : workspace.loadingConversation)}
                    minHeight="calc(var(--space-24) * 2)"
                    skeleton={<>{restoring && <p className="ai-chat-restoring" role="status">Opening your latest chat for this view…</p>}<ChatSkeleton /></>}
                >
                    {workspace.accessDenied ? <AvailabilityState status={{ ...status, error: workspace.error }} page={page} onRetry={loadStatus} /> : view === 'history' ? <section className="ai-chat-history" aria-label="Recent chats">
                        <div className="ai-chat-section-heading">
                            <h4>Recent chats</h4>
                            <p>For this page and its current filters.</p>
                        </div>
                        {historyError ? <div className="ai-chat-error" role="alert">
                            <p>{workspace.error.message}</p>
                            {workspace.error.retryable && <AppButton variant="secondary" onClick={retry}>Retry chats</AppButton>}
                        </div> : !workspace.conversations.length ? <div className="ai-chat-state">
                            <span className="ai-chat-state__icon" aria-hidden="true"><IconClock /></span>
                            <h4>No recent chats for this view</h4>
                            <p>Start with a question about this page. Your chats stay available for 7 days.</p>
                            <AppButton variant="secondary" onClick={startNew}>Start a chat</AppButton>
                        </div> : <ol className="ai-chat-history__list">
                            {workspace.conversations.map((chat) => <li key={chat.id}>
                                <AppButton variant="ghost" contentLayout="grid" className="ai-chat-history__open"
                                    disabled={workspace.deleting || workspace.sending} onClick={() => void openChat(chat)}
                                    aria-current={workspace.conversation?.id === chat.id ? 'true' : undefined}>
                                    <span className="ai-chat-history__title" title={chat.title}>{chat.title || 'Untitled chat'}</span>
                                    <span className="ai-chat-history__date">{formatDate(chat.updatedAt)} · Deletes {formatDate(chat.expiresAt)}</span>
                                </AppButton>
                                <AppButton variant="ghost" className="ai-chat-icon-button" icon={<IconTrash />}
                                    aria-label={`Delete chat: ${chat.title || 'Untitled chat'}`} title="Delete chat"
                                    disabled={workspace.deleting || workspace.sending} onClick={() => setDeleteTarget(chat)} />
                            </li>)}
                        </ol>}
                        <AppPagination page={workspace.pagination.page} pageCount={workspace.pagination.pages}
                            totalRecords={workspace.pagination.total} loading={workspace.loadingHistory || workspace.deleting}
                            onChange={(nextPage) => void loadHistory(nextPage)} ariaLabel="Recent chats pagination" />
                        {status.data?.canManageModel && <ModelSelector status={status} onChanged={loadStatus} />}
                    </section> : <>
                        {hasChat ? <div className="ai-chat-log" role="log" aria-label="Conversation with Sunaar AI" aria-live="polite" aria-relevant="additions text">
                            {workspace.conversation && <div className="ai-chat-conversation-heading">
                                <span title={formatDate(workspace.conversation.expiresAt, fullDateFormatter)}>
                                    Deletes {formatDate(workspace.conversation.expiresAt)}
                                </span>
                                <AppButton variant="ghost" size="sm" icon={<IconTrash />} disabled={working}
                                    onClick={() => setDeleteTarget(workspace.conversation)}>Delete chat</AppButton>
                            </div>}
                            {workspace.messages.map((message) => <ChatMessage key={message.id} message={message} failed={Boolean(workspace.failedRequest)} />)}
                        </div> : available ? <div className="ai-chat-welcome">
                            <span className="ai-chat-welcome__icon" aria-hidden="true"><IconMessage /></span>
                            <h4>Let’s work through this page.</h4>
                            <p>{page.mode === 'live'
                                ? 'Understand your progress, check a calculation, or plan the next practical step.'
                                : 'Understand this workflow, its controls and the next step to take.'}</p>
                            <div className="ai-chat-suggestions">
                                {questions.map((question) => <AppButton key={question} variant="secondary" className="ai-chat-suggestion"
                                    iconRight={<IconArrowR />} onClick={() => void submit(question)} disabled={working}>
                                    {question}
                                </AppButton>)}
                            </div>
                            <p className="ai-chat-scope-note"><IconShield aria-hidden="true" />
                                {page.mode === 'live' ? 'Answers use the report data your role can access.' : 'Page guidance only. Live data analysis is not enabled on this page yet.'}
                            </p>
                        </div> : <AvailabilityState status={status} page={page} onRetry={loadStatus} />}
                        {workspace.sending && <div className="ai-chat-thinking" role="status" aria-live="polite">
                            <span>{page?.mode === 'live' ? 'Reading your report…' : 'Preparing page guidance…'}</span>
                            <ChatSkeleton />
                        </div>}
                        {workspace.error && (workspace.error.operation !== 'history' || workspace.restoreStatus === 'error') && !deleteTarget && <div className="ai-chat-error" role="alert">
                            <p>{workspace.error.message}</p>
                            {workspace.error.retryable && <AppButton variant="secondary" disabled={working} onClick={retry}>Try again</AppButton>}
                            {(workspace.restoreStatus === 'error' || ['context', 'expired'].includes(workspace.error.kind)) && <AppButton variant="ghost" onClick={startNew}>Start a new chat</AppButton>}
                        </div>}
                    </>}
                </AsyncContentRegion>
            </div>
            {showLatest && view === 'chat' && <div className="ai-chat-jump">
                <AppButton variant="secondary" size="sm" onClick={scrollToLatest}>Latest reply</AppButton>
            </div>}
        </FormDrawer>
        <ConfirmDialog
            open={Boolean(deleteTarget) && open && !workspace.accessDenied && workspace.error?.kind !== 'expired'} title="Delete chat?" confirmLabel="Delete chat"
            message={<>
                <p>Delete “{deleteTarget?.title || 'Untitled chat'}”? Its messages will be removed now.</p>
                {workspace.error?.operation === 'delete' && <p role="alert">{workspace.error.message}</p>}
            </>}
            busy={workspace.deleting} onConfirm={removeChat}
            onCancel={() => { if (!workspace.deleting) setDeleteTarget(null); }} fallbackFocusRef={panelHeadingRef}
        />
    </>;
}

export function AiAssistant() {
    const assistant = useAiAssistant();
    const openerRef = useRef(null);
    if (!assistant || !assistant.eligible || assistant.status.error?.kind === 'denied') return null;
    const { open, setOpen, page, scopeKey } = assistant;
    return <>
        <AppButton
            ref={openerRef} variant="secondary" className={`ai-assistant-launcher ${open ? 'is-open' : ''}`}
            icon={<IconMessage />} onClick={() => setOpen(true)}
            aria-label={page?.title ? `Ask AI about this page: ${page.title}` : 'Ask AI about this page'}
            aria-haspopup="dialog" aria-expanded={open} aria-hidden={open || undefined}
            tabIndex={open ? -1 : undefined} title="Ask about this page"
        ><span>Ask AI</span><span className="ai-assistant-launcher__context">This page</span></AppButton>
        <AssistantPanel key={scopeKey} assistant={assistant} openerRef={openerRef} />
    </>;
}

export default AiAssistant;
