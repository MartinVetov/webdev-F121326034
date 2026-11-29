'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb, count, startApp, request } = require('./helpers');

let pool;
let app;
let plain;
let profile;

test.before(async () => {
  pool = await openDb();
  const google = {
    authorizationUrl: ({ state }) => `https://accounts.example/auth?state=${state}`,
    exchangeCode: async () => profile,
  };
  app = await startApp(pool, { google, sessionSecret: 'test-secret' });
  plain = await startApp(pool);
});
test.beforeEach(async () => {
  await resetDb(pool);
  profile = { subject: 'g-1', email: 'ana@example.com', emailVerified: true, name: 'Ana' };
});
test.after(async () => {
  await app.close();
  await plain.close();
  await pool.end();
});

// Step 1 as a browser sees it: where it is sent, and the cookie it must bring back.
async function start() {
  const res = await request(app.base, '/auth/google');
  const cookie = res.setCookie.find((c) => c.startsWith('g_tx='));
  return { res, cookie: cookie.split(';')[0], rawCookie: cookie, state: new URL(res.location).searchParams.get('state') };
}

const callback = (query, cookie) => request(app.base, `/auth/google/callback?${new URLSearchParams(query)}`, { cookie });

test('AC-12 the Google button is shown only when Google sign-in is configured', async () => {
  assert.match((await request(app.base, '/signin')).text, /Continue with Google/);
  assert.match((await request(app.base, '/signup')).text, /Continue with Google/);
  assert.ok(!(await request(plain.base, '/signin')).text.includes('Continue with Google'));
  assert.equal((await request(plain.base, '/auth/google')).status, 404);
});

test('AC-14 starting sends the browser to Google with a state and sets a signed HttpOnly SameSite=Lax cookie', async () => {
  const { res, rawCookie, state } = await start();
  assert.equal(res.status, 302);
  assert.ok(state.length >= 16);
  assert.match(rawCookie, /HttpOnly/i);
  assert.match(rawCookie, /SameSite=Lax/i);
  assert.match(rawCookie, /Path=\/auth\/google/);
});

const signUpAna = async () =>
  (await request(app.base, '/signup', { method: 'POST', form: { displayName: 'Ana', email: 'ana@example.com', password: 'correct horse' } })).cookie;

test('AC-12 a Google sign-in whose email belongs to an existing account is refused with a readable page and no link', async () => {
  await signUpAna();
  const { cookie, state } = await start();
  const res = await callback({ code: 'abc', state }, cookie);
  assert.equal(res.status, 409);
  assert.match(res.text, /An account with this email already exists\. Sign in with your password, then connect Google on your Account page/);
  assert.match(res.text, /role="alert"/);
  assert.equal(res.cookie, null, 'no session cookie');
  assert.equal(await count(pool, 'identities'), 0);
});

test('AC-12 a signed-in user connects Google on the Account page, then signs in with Google as the same user', async () => {
  const sid = await signUpAna();
  const page = await request(app.base, '/account', { cookie: sid });
  assert.equal(page.status, 200);
  assert.match(page.text, /<form method="post" action="\/auth\/google\/connect">/);
  const begun = await request(app.base, '/auth/google/connect', { method: 'POST', cookie: sid });
  assert.equal(begun.status, 302);
  const tx = begun.setCookie.find((c) => c.startsWith('g_tx=')).split(';')[0];
  const state = new URL(begun.location).searchParams.get('state');
  const done = await callback({ code: 'abc', state }, `${sid}; ${tx}`);
  assert.equal(done.status, 302);
  assert.equal(done.location, '/account?notice=googleconnected');
  assert.equal(done.cookie, null, 'connecting does not start a new session');
  assert.equal(await count(pool, 'identities'), 1);
  assert.match((await request(app.base, '/account?notice=googleconnected', { cookie: sid })).text, /Your Google account is connected\./);

  const again = await start();
  const signedIn = await callback({ code: 'abc', state: again.state }, again.cookie);
  assert.equal(signedIn.location, '/groups?notice=welcome');
  assert.ok(signedIn.cookie);
  assert.equal(await count(pool, 'users'), 1);
});

test('AC-12 connecting needs a signed-in user, and a connect cannot be finished in another person\'s browser', async () => {
  const nobody = await request(app.base, '/auth/google/connect', { method: 'POST' });
  assert.deepEqual([nobody.status, nobody.location], [302, '/signin']);
  assert.equal((await request(app.base, '/account')).location, '/signin');

  const sid = await signUpAna();
  const begun = await request(app.base, '/auth/google/connect', { method: 'POST', cookie: sid });
  const tx = begun.setCookie.find((c) => c.startsWith('g_tx=')).split(';')[0];
  const state = new URL(begun.location).searchParams.get('state');
  const res = await callback({ code: 'abc', state }, tx); // same cookie, but no session
  assert.equal(res.status, 403);
  assert.match(res.text, /Please sign in again, then connect Google/);
  assert.equal(await count(pool, 'identities'), 0);
});

test('AC-12 a new Google user is created and signed in', async () => {
  const { cookie, state } = await start();
  const res = await callback({ code: 'abc', state }, cookie);
  assert.equal(res.location, '/groups?notice=welcome');
  assert.equal(await count(pool, 'users'), 1);
});

test('AC-13 an unverified Google email that matches nobody is refused with a readable page and creates nothing', async () => {
  profile = { ...profile, emailVerified: false };
  const { cookie, state } = await start();
  const res = await callback({ code: 'abc', state }, cookie);
  assert.equal(res.status, 403);
  assert.match(res.text, /not verified, so we cannot create an account/);
  assert.equal(res.cookie, null);
  assert.equal(await count(pool, 'users'), 0);
});

test('AC-12 a failed connect shows the Account page with the reason', async () => {
  const sid = await signUpAna();
  await pool.query(`INSERT INTO users (email, display_name) VALUES ('bob@example.com', 'Bob')`);
  await pool.query(`INSERT INTO identities (user_id, provider, subject) SELECT id, 'google', 'g-1' FROM users WHERE email = 'bob@example.com'`);
  const begun = await request(app.base, '/auth/google/connect', { method: 'POST', cookie: sid });
  const tx = begun.setCookie.find((c) => c.startsWith('g_tx=')).split(';')[0];
  const res = await callback({ code: 'abc', state: new URL(begun.location).searchParams.get('state') }, `${sid}; ${tx}`);
  assert.equal(res.status, 409);
  assert.match(res.text, /<h1>Account<\/h1>/);
  assert.match(res.text, /This Google account is already connected to another account/);
  assert.match(res.text, /Connect Google/);
});

test('the Account page shows no Google section when Google sign-in is not configured', async () => {
  const sid = (await request(plain.base, '/signup', { method: 'POST', form: { displayName: 'Ana', email: 'ana@example.com', password: 'correct horse' } })).cookie;
  const page = await request(plain.base, '/account', { cookie: sid });
  assert.equal(page.status, 200);
  assert.match(page.text, /ana@example\.com/);
  assert.ok(!page.text.includes('Connect Google'));
});

test('AC-14 a callback with the wrong state is HTTP 400 and creates no session', async () => {
  const { cookie } = await start();
  const res = await callback({ code: 'abc', state: 'forged' }, cookie);
  assert.equal(res.status, 400);
  assert.match(res.text, /Google sign-in could not be verified/);
  assert.equal(res.cookie, null);
  assert.equal(await count(pool, 'auth_sessions'), 0);
  assert.equal(await count(pool, 'users'), 0);
});

test('AC-14 a callback without the sign-in cookie is HTTP 400 and creates no session', async () => {
  const { state } = await start();
  const res = await callback({ code: 'abc', state });
  assert.equal(res.status, 400);
  assert.match(res.text, /Your Google sign-in expired/);
  assert.equal(await count(pool, 'auth_sessions'), 0);
});

test('AC-14 the sign-in cookie works once: replaying a finished callback with the cookie of the next attempt fails', async () => {
  const first = await start();
  const second = await start();
  const res = await callback({ code: 'abc', state: first.state }, second.cookie);
  assert.equal(res.status, 400);
});

test('AC-14 a person who cancels at Google gets a readable page', async () => {
  const { cookie, state } = await start();
  const res = await callback({ error: 'access_denied', state }, cookie);
  assert.equal(res.status, 400);
  assert.match(res.text, /Google sign-in was cancelled/);
});

test('AC-14 an unexpected failure inside the callback does not leak details', async () => {
  profile = null; // makes the service fail in an unexpected way after Google answers
  const { cookie, state } = await start();
  const log = console.error;
  console.error = () => {};
  try {
    const res = await callback({ code: 'abc', state }, cookie);
    assert.equal(res.status, 500);
    assert.match(res.text, /Something went wrong/);
    assert.ok(!res.text.includes('TypeError'));
  } finally {
    console.error = log;
  }
});
