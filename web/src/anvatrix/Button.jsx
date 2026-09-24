import { forwardRef } from 'react';
import { Icon } from './icons.jsx';

export const Button = forwardRef(function Button({
    label,
    children,
    variant = 'primary',
    size,
    block = false,
    icon,
    type = 'button',
    disabled = false,
    loading = false,
    onClick,
    className = '',
    ...rest
}, ref) {
    const tone = variant === 'text' ? 'ghost' : variant;
    const classes = [
        'ax-btn',
        `ax-btn-${tone}`,
        size === 'sm' ? 'ax-btn-sm' : '',
        size === 'lg' ? 'ax-btn-lg' : '',
        block ? 'ax-btn-block' : '',
        className,
    ].filter(Boolean).join(' ');
    const body = children ?? (label ? <span>{label}</span> : null);
    const glyph = typeof icon === 'string'
        ? <Icon name={icon} size={size === 'sm' ? 16 : 20} />
        : icon || null;
    return (
        <button
            ref={ref}
            type={type}
            className={classes}
            disabled={disabled || loading}
            aria-busy={loading || undefined}
            onClick={onClick}
            {...rest}
        >
            {glyph}
            {body}
        </button>
    );
});

export const IconButton = forwardRef(function IconButton({
    label,
    icon = 'close',
    size,
    variant,
    type = 'button',
    disabled = false,
    onClick,
    className = '',
    ...rest
}, ref) {
    const classes = [
        'ax-iconbtn',
        size === 'sm' ? 'ax-iconbtn-sm' : '',
        size === 'lg' ? 'ax-iconbtn-lg' : '',
        variant === 'outline' ? 'ax-iconbtn-outline' : '',
        variant === 'danger' ? 'ax-iconbtn-danger' : '',
        className,
    ].filter(Boolean).join(' ');
    return (
        <button
            ref={ref}
            type={type}
            className={classes}
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
            {...rest}
        >
            <Icon name={icon} size={size === 'sm' ? 16 : 20} />
        </button>
    );
});

export function Badge({ label, tone = 'neutral' }) {
    return <span className={`ax-badge ax-badge-${tone}`}>{label}</span>;
}
