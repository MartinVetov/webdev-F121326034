'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

test('GET /health answers ok without touching a database', async () => {
  // The services are never called for /health, so empty stand-ins are enough.
  const server = createApp({ services: { auth: {}, groups: {}, googleSignIn: {}, suggestions: {} } }).listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  } finally {
    server.close();
  }
});
