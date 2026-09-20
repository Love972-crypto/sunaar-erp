import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { trainingApi } from '../../src/api/training.js';
import { useTrainingEngagement } from '../../src/pages/training/useTrainingEngagement.js';

// Promise-controlled operations exercise the real hook. Nothing leaves this
// fixture: no real auth storage, session write, media URL or external request.
const calls = [];
let failKeepalive = false;
const invoke = (kind, id, payload) => new Promise((resolve, reject) => {
    calls.push({ kind, id, payload, resolve, reject, settled: false });
});
const sessionResources = new Map();
trainingApi.startSession = (id, clientStartKey) => invoke('start', id, {clientStartKey});
trainingApi.heartbeatSession = (id, payload) => invoke('heartbeat', id, payload);
trainingApi.endSession = (id, payload) => invoke('end', id, payload);
trainingApi.endSessionKeepalive = (id, payload) => {
    calls.push({ kind: 'keepalive', id, payload, settled: true });
    if (failKeepalive) return Promise.reject(new Error('Synthetic close failed'));
    return Promise.resolve({data:{sessionId:id,resourceId:sessionResources.get(id),status:'ended',acceptedSeconds:0,
        acknowledgedSequence:payload.sequence,lastSequence:payload.sequence,startedAt:'2026-09-14T00:00:00Z',
        activeSeconds:0,lastPositionSeconds:0,endedAt:'2026-09-14T00:00:00Z',endReason:payload.endReason}});
};

function Fixture() {
    const [resource, setResource] = useState(1);
    const tracking = useTrainingEngagement({ resourceId: resource, sessionKey: String(resource), ready: true });
    useEffect(() => {
        window.trainingLifecycleFixture = {
            move: setResource,
            failKeepalive: () => { failKeepalive = true; },
            flush: () => { void tracking.flush(); },
            end: reason => { void tracking.end(reason); },
            calls: () => calls.map(({ kind, id, payload, settled }, index) => ({ index, kind, id, payload, settled })),
            resolve: (index, data) => {
                const call=calls[index];call.settled=true;
                if(call.kind==='start')sessionResources.set(data.sessionId,Number(call.id));
                // These tests target lifecycle ownership; adapt their valid
                // synthetic receipts to the additive v2 server contract.
                call.resolve({data:{resourceId:call.kind==='start'?Number(call.id):sessionResources.get(Number(call.id)),
                    clientStartKey:call.payload?.clientStartKey,acknowledgedSequence:call.kind==='start'?null:call.payload.sequence,
                    lastSequence:call.kind==='start'?0:call.payload.sequence,activeSeconds:0,acceptedSeconds:0,
                    lastPositionSeconds:0,status:'open',startedAt:'2026-09-14T00:00:00Z',...data}});
            },
            reject: index => { const call = calls[index]; call.settled = true; call.reject(new Error('Synthetic request failed')); },
        };
    }, [tracking]);
    return <main><h1>Training lifecycle fixture</h1><output data-testid="resource">{resource}</output>
        <output data-testid="status">{tracking.status}</output><output data-testid="error">{tracking.error}</output></main>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
