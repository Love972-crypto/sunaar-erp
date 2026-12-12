import { useEffect, useRef, useState } from 'react';
import { registerPlugin } from '@capacitor/core';
import { Button } from '../../../anvatrix/Button.jsx';
import { isAndroidSession } from '../../../utils/dailySession.js';
import { getApiErrorMessage } from '../../../utils/errorText.js';

const phone = registerPlugin('OccasionCall');

// A row can remain open while another employee records an opt-out or a manager
// reassigns it. The dialer must use the number returned by a new scoped ERP read.
export function VerifiedDial({ loadNumber, onUnavailable, fallbackHref, children, ...buttonProps }) {
    const active = useRef(null);
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => () => active.current?.abort(), []);

    async function dial() {
        if (active.current) return;
        const request = new AbortController();
        active.current = request;
        setChecking(true);
        setError('');
        try {
            const value = await loadNumber(request.signal);
            if (request.signal.aborted) return;
            const number = String(value || '').replace(/[\s().-]/g, '');
            if (!/^\+?\d{6,15}$/.test(number)) {
                setError('ERP no longer has a callable number for this customer.');
                onUnavailable?.();
                return;
            }
            if (isAndroidSession()) await phone.dial({ number });
            else window.location.assign(`tel:${number}`);
        } catch (problem) {
            if (request.signal.aborted) return;
            setError(getApiErrorMessage(problem, 'Could not verify this call with ERP. Try again.'));
            if ([403, 404, 409].includes(problem.response?.status)) onUnavailable?.();
        } finally {
            if (!request.signal.aborted) {
                active.current = null;
                setChecking(false);
            }
        }
    }

    if (fallbackHref && !isAndroidSession()) {
        return <a className={buttonProps.className} href={fallbackHref} title={buttonProps.title}>{children}</a>;
    }
    return <>
        <Button {...buttonProps} disabled={checking || buttonProps.disabled} onClick={dial}>{children}</Button>
        {error && <span className="customer360-error" role="alert">{error}</span>}
    </>;
}
