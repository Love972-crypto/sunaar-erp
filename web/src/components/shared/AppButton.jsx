import { forwardRef, useId } from 'react';
import './AppButton.css';

export const AppButton = forwardRef(({
    variant = 'primary',
    size = 'md',
    loading = false,
    disabled = false,
    icon,
    iconRight,
    fullWidth = false,
    type = 'button',
    className = '',
    children,
    ...rest
}, forwardedRef) => {
    const labelId = useId();
    const classes = [
        'app-button',
        `app-button--${variant}`,
        `app-button--${size}`,
        fullWidth ? 'app-button--full' : '',
        loading ? 'is-loading' : '',
        className,
    ].filter(Boolean).join(' ');

    return (
        <button
            ref={forwardedRef}
            type={type}
            className={classes}
            disabled={disabled || loading}
            aria-busy={loading || undefined}
            aria-labelledby={rest['aria-label'] || rest['aria-labelledby'] ? undefined : labelId}
            {...rest}
        >
            {loading && <span className="app-button__spinner" aria-hidden />}
            {icon && <span className="app-button__icon" aria-hidden>{icon}</span>}
            <span id={labelId} className="app-button__label">{children}</span>
            {iconRight && <span className="app-button__icon" aria-hidden>{iconRight}</span>}
        </button>
    );
});

AppButton.displayName = 'AppButton';

export default AppButton;
