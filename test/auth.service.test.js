'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb, count } = require('./helpers');
const { createAuthService, hashPassword, verifyPassword } = require('../src/services/auth');

let pool;
let auth;

test.before(async () => {
  pool = await openDb();
  auth = createAuthService({ pool });
});
test.beforeEach(() => resetDb(pool));
test.after(() => pool.end());

const ana = { email: 'ana@example.com', password: 'correct horse', displayName: 'Ana' };

test('AC-1 signing up stores a scrypt hash that does not contain the password', async () => {
  const { user, token } = await auth.signUp(ana);
  assert.equal(user.email, ana.email);
  assert.ok(token.length > 20);
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
  assert.match(rows[0].password_hash, /^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.ok(!rows[0].password_hash.includes(ana.password));
});

test('AC-1 the same password gets a different hash for each user (random salt)', async () => {
  assert.notEqual(await hashPassword('same password'), await hashPassword('same password'));
});

test('AC-1 the cookie token is stored only as a hash', async () => {
  const { token } = await auth.signUp(ana);
  const { rows } = await pool.query('SELECT token_hash FROM auth_sessions');
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, token);
});

test('AC-1 signing up with an email that is taken is refused with a conflict', async () => {
  await auth.signUp(ana);
  await assert.rejects(auth.signUp({ ...ana, email: 'ANA@example.com' }), { code: 'conflict' });
  assert.equal(await count(pool, 'users'), 1);
});

test('AC-1 signing up with bad input is refused and creates nothing', async () => {
  const bad = [
    [{ ...ana, email: undefined }, /valid email/],
    [{ ...ana, email: 'no-at-sign' }, /valid email/],
    [{ ...ana, email: `${'a'.repeat(250)}@example.com` }, /valid email/],
    [{ ...ana, displayName: '   ' }, /name/],
    [{ ...ana, displayName: 'x'.repeat(81) }, /name/],
    [{ ...ana, displayName: undefined }, /name/],
    [{ ...ana, password: undefined }, /password/],
    [{ ...ana, password: 'short' }, /password/],
    [{ ...ana, password: 'x'.repeat(129) }, /password/],
  ];
  for (const [input, message] of bad) {
    await assert.rejects(auth.signUp(input), (err) => err.code === 'invalid' && message.test(err.message));
  }
  assert.equal(await count(pool, 'users'), 0);
});

test('AC-1 a signed-in user is recognised from the session token', async () => {
  const { token } = await auth.signUp(ana);
  const user = await auth.authenticate(token);
  assert.equal(user.displayName, 'Ana');
  assert.equal(user.passwordHash, undefined, 'the password hash never leaves the service');
});

test('AC-1 no token, an unknown token and an expired token all mean signed out', async () => {
  const { token } = await auth.signUp(ana);
  assert.equal(await auth.authenticate(undefined), null);
  assert.equal(await auth.authenticate('not-a-real-token'), null);
  await pool.query(`UPDATE auth_sessions SET expires_at = now() - interval '1 minute'`);
  assert.equal(await auth.authenticate(token), null);
});

test('AC-1 signing out deletes the session, and signing out twice is harmless', async () => {
  const { token } = await auth.signUp(ana);
  await auth.signOut(token);
  assert.equal(await count(pool, 'auth_sessions'), 0);
  assert.equal(await auth.authenticate(token), null);
  await auth.signOut(undefined);
});

test('AC-1 signing in with the right password starts a new session', async () => {
  await auth.signUp(ana);
  const { user } = await auth.signIn({ email: ' Ana@Example.com ', password: ana.password });
  assert.equal(user.displayName, 'Ana');
  assert.equal(await count(pool, 'auth_sessions'), 2);
});

test('AC-2 a wrong password is refused with one message and creates no session', async () => {
  await auth.signUp(ana);
  await pool.query('DELETE FROM auth_sessions');
  await assert.rejects(auth.signIn({ email: ana.email, password: 'wrong password' }), {
    code: 'unauthenticated',
    message: 'Wrong email or password',
  });
  assert.equal(await count(pool, 'auth_sessions'), 0);
});

test('AC-2 an unknown email gets the same message as a wrong password', async () => {
  await assert.rejects(auth.signIn({ email: 'nobody@example.com', password: 'whatever it is' }), {
    code: 'unauthenticated',
    message: 'Wrong email or password',
  });
  await assert.rejects(auth.signIn({}), { message: 'Wrong email or password' });
  assert.equal(await count(pool, 'auth_sessions'), 0);
});

test('AC-2 an account with no password (provider only) cannot sign in with one', async () => {
  await pool.query(`INSERT INTO users (email, display_name) VALUES ('g@example.com', 'Provider user')`);
  await assert.rejects(auth.signIn({ email: 'g@example.com', password: 'anything at all' }), {
    code: 'unauthenticated',
  });
  assert.equal(await count(pool, 'auth_sessions'), 0);
});

test('AC-2 verifyPassword is true only for the password that was hashed', async () => {
  const stored = await hashPassword('right one');
  assert.equal(await verifyPassword('right one', stored), true);
  assert.equal(await verifyPassword('wrong one', stored), false);
});
