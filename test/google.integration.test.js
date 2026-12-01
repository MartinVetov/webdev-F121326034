'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createGoogleClient } = require('../src/integrations/google');

// No network and no database: Google is played by a fake `fetch` and a key pair made here.
const CLIENT_ID = 'client-123.apps.example';
const REDIRECT = 'http://localhost:3000/auth/google/callback';
const NOW = 1_800_000_000_000;

function makeKey(kid = 'key-1') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' } };
}

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function makeToken(key, claims = {}, header = {}) {
  const head = b64({ alg: 'RS256', kid: key.kid, ...header });
  const body = b64({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: 'google-sub-1',
    email: 'ana@example.com',
    email_verified: true,
    name: 'Ana',
    nonce: 'nonce-1',
    exp: NOW / 1000 + 600,
    ...claims,
  });
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key.privateKey).toString('base64url');
  return `${head}.${body}.${signature}`;
}

// A fake Google: serves the keys and, for the token endpoint, whatever `idToken` is set to.
function fakeGoogle({ keys, idToken, tokenStatus = 200, keysStatus = 200 }) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.includes('/certs')) return Response.json({ keys }, { status: keysStatus });
    return Response.json({ id_token: idToken() }, { status: tokenStatus });
  };
  return { fetchImpl, calls };
}

function clientFor(fake, now = () => NOW) {
  return createGoogleClient({
    clientId: CLIENT_ID,
    clientSecret: 'secret-xyz',
    redirectUri: REDIRECT,
    fetchImpl: fake.fetchImpl,
    now,
  });
}

const exchange = (client, extra = {}) => client.exchangeCode({ code: 'code-1', codeVerifier: 'verifier-1', nonce: 'nonce-1', ...extra });

test('the authorization URL asks for the code flow with state, nonce and an S256 PKCE challenge', () => {
  const client = clientFor(fakeGoogle({ keys: [], idToken: () => '' }));
  const url = new URL(client.authorizationUrl({ state: 'st', codeChallenge: 'ch', nonce: 'no' }));
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const p = url.searchParams;
  assert.equal(p.get('response_type'), 'code');
  assert.equal(p.get('client_id'), CLIENT_ID);
  assert.equal(p.get('redirect_uri'), REDIRECT);
  assert.equal(p.get('scope'), 'openid email profile');
  assert.equal(p.get('state'), 'st');
  assert.equal(p.get('nonce'), 'no');
  assert.equal(p.get('code_challenge'), 'ch');
  assert.equal(p.get('code_challenge_method'), 'S256');
  assert.ok(!url.toString().includes('secret-xyz'), 'the client secret is never in the browser URL');
});

test('a valid ID token gives the profile, and the code is sent with the verifier and the secret', async () => {
  const key = makeKey();
  const fake = fakeGoogle({ keys: [key.jwk], idToken: () => makeToken(key) });
  const profile = await exchange(clientFor(fake));
  assert.deepEqual(profile, { subject: 'google-sub-1', email: 'ana@example.com', emailVerified: true, name: 'Ana' });
  const tokenCall = fake.calls.find((c) => c.url.includes('/token'));
  const body = new URLSearchParams(tokenCall.options.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'code-1');
  assert.equal(body.get('code_verifier'), 'verifier-1');
  assert.equal(body.get('client_secret'), 'secret-xyz');
  assert.equal(body.get('redirect_uri'), REDIRECT);
  assert.ok(tokenCall.options.signal, 'the call has a timeout');
});

test('an email that Google does not mark as verified is reported as unverified', async () => {
  const key = makeKey();
  for (const claim of [false, undefined, 'true']) {
    const fake = fakeGoogle({ keys: [key.jwk], idToken: () => makeToken(key, { email_verified: claim }) });
    assert.equal((await exchange(clientFor(fake))).emailVerified, false, String(claim));
  }
});

test('an ID token that fails any check is rejected', async () => {
  const key = makeKey();
  const stranger = makeKey('key-1'); // same key id, different key: the signature cannot match
  const cases = {
    'signed with another key': () => makeToken(stranger),
    'wrong issuer': () => makeToken(key, { iss: 'https://evil.example' }),
    'wrong audience': () => makeToken(key, { aud: 'someone-else' }),
    expired: () => makeToken(key, { exp: NOW / 1000 - 1 }),
    'no expiry': () => makeToken(key, { exp: undefined }),
    'wrong nonce': () => makeToken(key, { nonce: 'other' }),
    'no email': () => makeToken(key, { email: undefined }),
    'no subject': () => makeToken(key, { sub: undefined }),
    'HS256 instead of RS256': () => makeToken(key, {}, { alg: 'HS256' }),
    'alg none': () => makeToken(key, {}, { alg: 'none' }),
    'unknown key id': () => makeToken(key, {}, { kid: 'nope' }),
    'not a token': () => 'abc',
  };
  for (const [name, idToken] of Object.entries(cases)) {
    const fake = fakeGoogle({ keys: [key.jwk], idToken });
    await assert.rejects(exchange(clientFor(fake)), Error, name);
  }
});

test('a token endpoint or keys endpoint error is an error, not a sign-in', async () => {
  const key = makeKey();
  await assert.rejects(exchange(clientFor(fakeGoogle({ keys: [key.jwk], idToken: () => makeToken(key), tokenStatus: 400 }))), /token endpoint answered 400/);
  await assert.rejects(exchange(clientFor(fakeGoogle({ keys: [key.jwk], idToken: () => makeToken(key), keysStatus: 503 }))), /keys endpoint answered 503/);
});

test('Google signing keys are cached for an hour and fetched again after that', async () => {
  const key = makeKey();
  const fake = fakeGoogle({ keys: [key.jwk], idToken: () => makeToken(key, { exp: NOW / 1000 + 99999 }) });
  let now = NOW;
  const client = clientFor(fake, () => now);
  const keyCalls = () => fake.calls.filter((c) => c.url.includes('/certs')).length;
  await exchange(client);
  await exchange(client);
  assert.equal(keyCalls(), 1);
  now += 61 * 60 * 1000;
  await exchange(client);
  assert.equal(keyCalls(), 2);
});
