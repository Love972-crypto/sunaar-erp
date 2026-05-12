import { forwardRef, useState } from 'react';

export const Field = forwardRef(function Field(
    { label, error, type = 'text', ...rest },
    ref,
) {
    const [show, setShow] = useState(false);
    const isPwd = type === 'password';
    const inputType = isPwd ? (show ? 'text' : 'password') : type;

    return (
        <div className="field">
            {label && <label className="field-label" htmlFor={rest.id}>{label}</label>}
            <div className="field-shell">
                <input
                    ref={ref}
                    type={inputType}
                    className={`field-input ${isPwd ? 'has-affix' : ''}`}
                    {...rest}
                />
                {isPwd && (
                    <button
                        type="button"
                        className="field-affix"
                        onClick={() => setShow((s) => !s)}
                        aria-label={show ? 'Hide password' : 'Show password'}
                        tabIndex={-1}
                    >
                        {show ? <EyeOff /> : <Eye />}
                    </button>
                )}
            </div>
            {error && <span className="field-error">{error}</span>}
        </div>
    );
});

const Eye = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
        <circle cx="12" cy="12" r="3" />
    </svg>
);
const EyeOff = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a18.6 18.6 0 0 1 4.16-5.04" />
        <path d="M22 12s-3.5-7-10-7a10 10 0 0 0-2.16.24" />
        <path d="M1 1l22 22" />
    </svg>
);
