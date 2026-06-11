import { AppButton } from './AppButton.jsx';
import { IconInfo, IconRefresh } from '../ui/Icons.jsx';

const DEFAULT_TITLE = {
    error: 'Unable to load data',
    empty: 'No records found',
    info: 'Nothing to show yet',
};

export const AppState = ({
    status = 'info',
    title,
    hint,
    action,
    onRetry,
    retryLabel = 'Retry',
    compact = false,
    icon,
    className = '',
    children,
    ...rest
}) => {
    const finalTitle = title || DEFAULT_TITLE[status] || DEFAULT_TITLE.info;
    const role = status === 'error' ? 'alert' : 'status';

    return (
        <section
            className={[
                'app-state',
                `app-state--${status}`,
                compact ? 'app-state--compact' : '',
                className,
            ].filter(Boolean).join(' ')}
            role={role}
            {...rest}
        >
            <span className="app-state__icon" aria-hidden>
                {icon || <IconInfo size={18} />}
            </span>
            <div className="app-state__body">
                <h3>{finalTitle}</h3>
                {hint && <p>{hint}</p>}
                {children}
            </div>
            {(action || onRetry) && (
                <div className="app-state__actions">
                    {action || (
                        <AppButton
                            variant="secondary"
                            size={compact ? 'sm' : 'md'}
                            icon={<IconRefresh size={13} />}
                            onClick={onRetry}
                        >
                            {retryLabel}
                        </AppButton>
                    )}
                </div>
            )}
        </section>
    );
};

export default AppState;
