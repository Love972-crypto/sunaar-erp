import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { trainingApi } from '../../src/api/training.js';
import { useTrainingEngagement } from '../../src/pages/training/useTrainingEngagement.js';

// Real hook, deterministic monotonic clock, synthetic operations only.
let clock = 1000;
Object.defineProperty(performance, 'now', { configurable: true, value: () => clock });
Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
const calls = [];
const invoke = (kind, id, payload) => new Promise((resolve, reject) => {
    calls.push({ kind, id, payload, resolve, reject, settled: false });
});
trainingApi.startSession = (id, clientStartKey) => invoke('start', id, {clientStartKey});
trainingApi.heartbeatSession = (id, payload) => invoke('heartbeat', id, payload);
trainingApi.endSession = (id, payload) => invoke('end', id, payload);
trainingApi.endSessionKeepalive = (id, payload) => invoke('keepalive', id, payload);

function Fixture() {
    const [active, setActive] = useState(false);
    const tracking = useTrainingEngagement({ resourceId: 1, sessionKey: 'actor:1/resource:1', ready: true, activityEligible: active });
    useEffect(() => {
        window.trainingProtocolFixture = {
            active: setActive,
            advance: milliseconds => { clock += milliseconds; },
            flush: () => { void tracking.flush(); },
            end: () => { void tracking.end('completed'); },
            hide: () => window.dispatchEvent(new Event('pagehide')),
            calls: () => calls.map(({ kind, id, payload, settled }, index) => ({ index, kind, id, payload, settled })),
            resolve: (index, data) => { const call=calls[index];call.settled=true;call.resolve({data}); },
            resolveKeepalive: (index, data, ok=true) => { const call=calls[index];call.settled=true;if(ok)call.resolve({data});else call.reject(new Error('Synthetic HTTP failure')); },
            reject: index => { const call=calls[index];call.settled=true;call.reject(new Error('Synthetic lost response')); },
        };
    }, [tracking]);
    return <main><output data-testid="status">{tracking.status}</output><output data-testid="error">{tracking.error}</output></main>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
