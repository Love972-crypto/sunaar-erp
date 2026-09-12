import { forwardRef } from 'react';
import { Link } from 'react-router-dom';
import './app-button.css';

// Optional `to` uses Router Link; omit it for the existing native button API.
// `variant="brand"` opts into the foundation gold action without reskinning
// existing primary buttons.
export const AppButton = forwardRef(({
    variant = 'primary',
    size = 'md',
    loading = false,
    disabled = false,
    icon,
    iconRight,
    fullWidth = false,
    contentLayout = 'inline',
    type = 'button',
    to,
    onClick,
    className = '',
    children,
    ...rest
}, forwardedRef) => {
    const isLink = to != null;
    const unavailable = disabled || loading;
    const classes = [
        'app-button',
        isLink ? 'app-button--link' : '',
        `app-button--${variant}`,
        `app-button--${size}`,
        fullWidth ? 'app-button--full' : '',
        contentLayout === 'grid' ? 'app-button--content-grid' : '',
        loading ? 'is-loading' : '',
        className,
    ].filter(Boolean).join(' ');

    const content = (
        <>
            {loading && <span className="app-button__spinner" aria-hidden />}
            {!loading && icon && <span className="app-button__icon" aria-hidden>{icon}</span>}
            <span className="app-button__label">{children}</span>
            {!loading && iconRight && <span className="app-button__icon" aria-hidden>{iconRight}</span>}
        </>
    );

    if (isLink) {
        if (unavailable) {
            // An unavailable link has no href, including for middle-click or
            // the browser's Open link action. Do not forward Router-only props.
            const {
                replace, state, relative, reloadDocument, preventScrollReset,
                ...anchorProps
            } = rest;
            const preventActivation = (event) => {
                event.preventDefault();
                event.stopPropagation();
            };
            return (
                <a
                    {...anchorProps}
                    ref={forwardedRef}
                    href={undefined}
                    role="link"
                    className={classes}
                    aria-disabled="true"
                    aria-busy={loading || undefined}
                    tabIndex={-1}
                    onClick={preventActivation}
                    onAuxClick={preventActivation}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') preventActivation(event);
                    }}
                >
                    {content}
                </a>
            );
        }

        return (
            <Link {...rest} ref={forwardedRef} to={to} className={classes} onClick={onClick}>
                {content}
            </Link>
        );
    }

    return (
        <button
            ref={forwardedRef}
            type={type}
            className={classes}
            disabled={unavailable}
            aria-busy={loading || undefined}
            onClick={onClick}
            {...rest}
        >
            {content}
        </button>
    );
});

AppButton.displayName = 'AppButton';

export default AppButton;
