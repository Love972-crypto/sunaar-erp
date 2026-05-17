export const AppButton = ({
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
}) => {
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
            type={type}
            className={classes}
            disabled={disabled || loading}
            aria-busy={loading || undefined}
            {...rest}
        >
            {loading && <span className="app-button__spinner" aria-hidden />}
            {!loading && icon && <span className="app-button__icon" aria-hidden>{icon}</span>}
            <span className="app-button__label">{children}</span>
            {!loading && iconRight && <span className="app-button__icon" aria-hidden>{iconRight}</span>}
        </button>
    );
};

export default AppButton;
