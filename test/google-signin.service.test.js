'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb, resetDb, count } = require('./helpers');
const { createAuthService } = require('../src/services/auth');
const { createGoogleSignInService } = require('../src/services/google-signin');

let pool;
let auth;

test.before(async () => {
  pool = await openDb();
  auth = createAuthService({ pool });
});
test.beforeEach(() => resetDb(pool));
test.after(() => pool.end());

const verified = { subject: 'g-1', email: 'ana@example.com', emailVerified: true, name: 'Ana from Google' };

// A fake Google that records what the service sends it and answers with `answer`.
function fakeGoogle(answer) {
  const calls = { authorize: [], exchange: [] };
  return {
    calls,
    authorizationUrl(args) {
      calls.authorize.push(args);
      return `https://accounts.example/auth?state=${args.state}`;
    },
    async exchangeCode(args) {
      calls.exchange.push(args);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

function setup(answer) {
  const google = fakeGoogle(answer);
  const service = createGoogleSignInService({ pool, auth, google, secret: 'test-secret' });
  return { google, service };
}

// Runs both steps the way a browser would, unless a part is overridden.
async function signIn({ google, service }, override = {}) {
  const { cookie } = service.begin();
  const { state } = google.calls.authorize.at(-1);
  return service.complete({ code: 'code-1', state, cookie, ...override });
}

const sessions = () => count(pool, 'auth_sessions');
const identities = () => count(pool, 'identities');
const users = () => count(pool, 'users');
const ctxConnected = (user) => createGoogleSignInService({ pool, auth, google: fakeGoogle(null), secret: 'test-secret' }).isConnected(user);

async function localAna() {
  return (await auth.signUp({ email: 'ana@example.com', password: 'correct horse', displayName: 'Ana' })).user;
}

// Runs a connect the way a browser would: started and finished by the signed-in `user`.
async function connect({ google, service }, user, override = {}) {
  const { cookie } = service.begin({ linkTo: user });
  const { state } = google.calls.authorize.at(-1);
  return service.complete({ code: 'code-1', state, cookie, currentUser: user, ...override });
}

test('AC-12 a Google sign-in whose email belongs to an existing account is refused: no link, no session', async () => {
  const ana = await localAna();
  await pool.query('DELETE FROM auth_sessions');
  for (const emailVerified of [true, false]) {
    await assert.rejects(
      signIn(setup({ ...verified, emailVerified })),
      (err) => err.code === 'conflict' && /already exists\. Sign in with your password, then connect Google/.test(err.message)
    );
  }
  assert.equal(await identities(), 0);
  assert.equal(await sessions(), 0);
  assert.equal(await users(), 1);
  assert.equal(await ctxConnected(ana), false);
});

test('AC-12 a signed-in user connects Google to their own account, and Google sign-in then lands in it', async () => {
  const ana = await localAna();
  const ctx = setup({ ...verified, email: 'ana.personal@gmail.com' }); // the Google email may differ
  assert.deepEqual(await connect(ctx, ana), { connected: true });
  assert.deepEqual((await pool.query('SELECT provider, subject, user_id FROM identities')).rows.map((r) => [r.provider, r.subject, Number(r.user_id)]), [['google', 'g-1', ana.id]]);
  assert.equal(await users(), 1, 'no second account is created');
  assert.equal(await ctxConnected(ana), true);
  await pool.query('DELETE FROM auth_sessions');
  const { session } = await signIn(ctx);
  assert.equal(session.user.id, ana.id);
  assert.equal((await auth.authenticate(session.token)).id, ana.id, 'the session is an ordinary session');
  assert.equal(await sessions(), 1);
  assert.equal(await connect(ctx, ana).then((r) => r.connected), true, 'connecting the same Google account again is harmless');
  assert.equal(await identities(), 1);
});

test('AC-12 a connect finishes only in the session of the person who started it', async () => {
  const ana = await localAna();
  const eve = (await auth.signUp({ email: 'eve@example.com', password: 'correct horse', displayName: 'Eve' })).user;
  const ctx = setup(verified);
  for (const currentUser of [null, eve]) {
    await assert.rejects(connect(ctx, ana, { currentUser }), (err) => err.code === 'forbidden' && /sign in again/i.test(err.message));
  }
  assert.equal(ctx.google.calls.exchange.length, 0, 'the code is never sent to Google');
  assert.equal(await identities(), 0);
});

test('AC-12 a Google account belongs to one user, and a user has one Google account', async () => {
  const ana = await localAna();
  const bob = (await auth.signUp({ email: 'bob@example.com', password: 'correct horse', displayName: 'Bob' })).user;
  await connect(setup(verified), ana);
  await assert.rejects(connect(setup(verified), bob), (err) => err.code === 'conflict' && err.message === 'This Google account is already connected to another account');
  await assert.rejects(connect(setup({ ...verified, subject: 'g-other' }), ana), (err) => err.code === 'conflict' && err.message === 'Your account is already connected to a Google account');
  assert.equal(await identities(), 1);
  await assert.rejects(pool.query(`INSERT INTO identities (user_id, provider, subject) VALUES ($1, 'google', 'g-x')`, [ana.id]), /identities_one_per_provider/, 'the database backs up the rule');
});

test('AC-12 a verified Google email that matches nobody creates an account without a password', async () => {
  const ctx = setup({ ...verified, email: 'new@example.com' });
  const { session } = await signIn(ctx);
  assert.equal(session.user.displayName, 'Ana from Google');
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE email = $1', ['new@example.com']);
  assert.equal(rows[0].password_hash, null);
  assert.equal(await identities(), 1);
  await assert.rejects(auth.signIn({ email: 'new@example.com', password: 'anything at all' }), { code: 'unauthenticated' });
  await signIn(ctx);
  assert.equal(await users(), 1, 'signing in again uses the link and adds nothing');
  assert.equal(await identities(), 1);
});

test('AC-12 the new account gets a name from the email when Google sends none, cut to 80 characters', async () => {
  const noName = setup({ ...verified, email: 'plain@example.com', subject: 'g-2', name: undefined });
  assert.equal((await signIn(noName)).session.user.displayName, 'plain');
  const longName = setup({ ...verified, email: 'long@example.com', subject: 'g-3', name: 'x'.repeat(200) });
  assert.equal((await signIn(longName)).session.user.displayName.length, 80);
});

test('AC-13 an unverified Google email that matches nobody creates no account', async () => {
  const ctx = setup({ ...verified, emailVerified: false });
  await assert.rejects(signIn(ctx), (err) => err.code === 'forbidden' && /not verified, so we cannot create an account/.test(err.message));
  assert.equal(await users(), 0);
  assert.equal(await identities(), 0);
  assert.equal(await sessions(), 0);
});

test('AC-13 an account that was already connected still signs in if Google later reports the email unverified', async () => {
  const ana = await localAna();
  await connect(setup(verified), ana);
  const { session } = await signIn(setup({ ...verified, emailVerified: false }));
  assert.equal(session.user.id, ana.id);
  assert.equal(await identities(), 1);
});

test('AC-14 a callback whose state does not match is refused, Google is never called, and no session is made', async () => {
  const ctx = setup(verified);
  for (const state of ['forged-state', undefined, '', 'x'.repeat(500)]) {
    await assert.rejects(signIn(ctx, { state }), { code: 'invalid', message: 'Google sign-in could not be verified. Please try again' });
  }
  assert.equal(ctx.google.calls.exchange.length, 0);
  assert.equal(await sessions(), 0);
  assert.equal(await users(), 0);
});

test('AC-14 a missing, edited or foreign sign-in cookie is refused', async () => {
  const ctx = setup(verified);
  const { cookie } = ctx.service.begin();
  const { state } = ctx.google.calls.authorize.at(-1);
  const [payload, mac] = cookie.split('.');
  const edited = Buffer.from(JSON.stringify({ state: 'mine', verifier: 'v', nonce: 'n', expiresAt: Date.now() + 1e6 })).toString('base64url');
  const foreign = createGoogleSignInService({ pool, auth, google: fakeGoogle(verified), secret: 'another-secret' }).begin().cookie;
  for (const bad of [undefined, '', 'nodot', `${payload}.`, `.${mac}`, `${edited}.${mac}`, `${payload}.${mac}x`, foreign]) {
    await assert.rejects(ctx.service.complete({ code: 'c', state, cookie: bad }), { code: 'invalid', message: 'Your Google sign-in expired. Please try again' });
  }
  assert.equal(ctx.google.calls.exchange.length, 0);
});

test('AC-14 a sign-in cookie older than ten minutes is refused', async (t) => {
  const ctx = setup(verified);
  const { cookie } = ctx.service.begin();
  const { state } = ctx.google.calls.authorize.at(-1);
  const real = Date.now();
  t.mock.method(Date, 'now', () => real + 11 * 60 * 1000);
  await assert.rejects(ctx.service.complete({ code: 'c', state, cookie }), { code: 'invalid' });
  assert.equal(await sessions(), 0);
});

test('AC-14 each sign-in gets its own state, and the PKCE challenge is the hash of the verifier that is sent', async () => {
  const ctx = setup(verified);
  await signIn(ctx);
  await signIn(ctx);
  const [first, second] = ctx.google.calls.authorize;
  assert.notEqual(first.state, second.state);
  assert.notEqual(first.nonce, second.nonce);
  const sent = ctx.google.calls.exchange[0];
  assert.equal(first.codeChallenge, crypto.createHash('sha256').update(sent.codeVerifier).digest('base64url'));
  assert.equal(sent.nonce, first.nonce);
  assert.ok(sent.codeVerifier.length >= 43, 'a PKCE verifier is at least 43 characters');
});

test('AC-14 a cancelled sign-in, a missing code or a Google failure is a readable refusal with no session', async () => {
  const ok = setup(verified);
  await assert.rejects(signIn(ok, { error: 'access_denied' }), { code: 'invalid', message: 'Google sign-in was cancelled' });
  await assert.rejects(signIn(ok, { code: undefined }), { code: 'invalid', message: 'Google did not send a sign-in code. Please try again' });
  await assert.rejects(signIn(ok, { code: '' }), { code: 'invalid' });
  const broken = setup(new Error('Google token endpoint answered 500 at internal-host'));
  await assert.rejects(signIn(broken), (err) => err.code === 'invalid' && err.message === 'Google sign-in failed. Please try again' && !/internal-host/.test(err.message));
  assert.equal(await sessions(), 0);
});

test('without a Google client the feature is off and both steps say so', async () => {
  const service = createGoogleSignInService({ pool, auth, google: null, secret: 'test-secret' });
  assert.equal(service.enabled, false);
  assert.throws(() => service.begin(), { code: 'not_found' });
  await assert.rejects(service.complete({ code: 'c', state: 's', cookie: 'x.y' }), { code: 'not_found' });
});
