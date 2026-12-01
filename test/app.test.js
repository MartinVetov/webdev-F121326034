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

test('every response carries the basic security headers and does not name the framework', async () => {
  const server = createApp({ services: { auth: {}, groups: {}, googleSignIn: {}, suggestions: {} } }).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const path of ['/health', '/styles.css', '/no-such-page']) {
      const res = await fetch(base + path);
      const csp = res.headers.get('content-security-policy');
      assert.match(csp, /default-src 'self'/, path);
      assert.match(csp, /frame-ancestors 'none'/, path);
      assert.match(csp, /form-action 'self' https:\/\/accounts\.google\.com/, path);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
      assert.equal(res.headers.get('referrer-policy'), 'same-origin', path);
      assert.equal(res.headers.get('x-powered-by'), null, path);
      assert.equal(res.headers.get('strict-transport-security'), null, 'no HSTS outside production');
    }
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      assert.equal((await fetch(base + '/health')).headers.get('strict-transport-security'), 'max-age=31536000');
    } finally {
      if (saved === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = saved;
    }
  } finally {
    server.close();
  }
});
