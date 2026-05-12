import { useState } from 'react';
import { IconEye, IconEyeOff } from './Icons.jsx';

/**
 * Drawer-style password input with eye toggle.
 * Pair with .d-field label + error <em> from the parent form.
 */
export const PasswordInput = ({ value, onChange, placeholder, autoComplete }) => {
    const [show, setShow] = useState(false);
    return (
        <div className="pwd-input">
            <input
                type={show ? 'text' : 'password'}
                value={value}
                onChange={onChange}
                placeholder={placeholder}
                autoComplete={autoComplete}
            />
            <button type="button"
                    className="pwd-eye"
                    onClick={() => setShow((s) => !s)}
                    tabIndex={-1}
                    aria-label={show ? 'Hide password' : 'Show password'}>
                {show ? <IconEyeOff size={14}/> : <IconEye size={14}/>}
            </button>
        </div>
    );
};

export default PasswordInput;
