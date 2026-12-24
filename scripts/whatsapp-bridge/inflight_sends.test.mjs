import { strict as assert } from 'node:assert';

import { createInflightSends } from './bridge_helpers.js';

const inflight = createInflightSends();

// A send that finishes keeps its own result.
assert.equal(await inflight.send(() => Promise.resolve('sent')), 'sent');

// A send stuck on a closed socket fails at once, and says the outcome is unknown.
const stuck = inflight.send(() => new Promise(() => {}));
inflight.drop();
await assert.rejects(stuck, /timed out.*delivery outcome unknown/);

// A send that starts while the socket is down waits for the next one, unless its caller gave up.
let started = 0;
const start = () => { started += 1; return Promise.resolve('queued'); };
const queued = inflight.send(start);
const abandoned = inflight.send(start, () => true);
assert.equal(started, 0);
inflight.reopen();
assert.equal(await queued, 'queued');
assert.equal(await abandoned, undefined);
assert.equal(started, 1);

// The next socket's sends are not affected by the earlier drop.
assert.equal(await inflight.send(() => Promise.resolve('again')), 'again');

console.log('inflight sends: ok');
