'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb, count, startApp, request } = require('./helpers');

let pool;
let app;

test.before(async () => {
  pool = await openDb();
  app = await startApp(pool);
});
test.beforeEach(() => resetDb(pool));
test.after(async () => {
  await app.close();
  await pool.end();
});

const form = { displayName: 'Ana', email: 'ana@example.com', password: 'correct horse' };

async function signUp() {
  const res = await request(app.base, '/signup', { method: 'POST', form });
  return res.cookie;
}

test('AC-1 signing up through the page sets an HttpOnly, SameSite=Lax session cookie and lands on the list', async () => {
  const res = await request(app.base, '/signup', { method: 'POST', form });
  assert.equal(res.status, 302);
  assert.equal(res.location, '/groups?notice=welcome');
  const cookie = res.setCookie.find((c) => c.startsWith('sid='));
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  const { rows } = await pool.query('SELECT password_hash FROM users');
  assert.match(rows[0].password_hash, /^scrypt:/);
  assert.ok(!rows[0].password_hash.includes(form.password));
});

test('AC-1 the Secure flag is added in production', async () => {
  process.env.NODE_ENV = 'production';
  try {
    const res = await request(app.base, '/signup', { method: 'POST', form });
    assert.match(res.setCookie.find((c) => c.startsWith('sid=')), /Secure/i);
  } finally {
    delete process.env.NODE_ENV;
  }
});

test('AC-1 signing up with a taken email shows a readable sentence and status 409', async () => {
  await signUp();
  const res = await request(app.base, '/signup', { method: 'POST', form });
  assert.equal(res.status, 409);
  assert.match(res.text, /An account with this email already exists/);
  assert.match(res.text, /role="alert"/);
  assert.equal(await count(pool, 'users'), 1);
});

test('AC-1 the sign-up and sign-in pages render, and a signed-in user is sent on to the list', async () => {
  assert.equal((await request(app.base, '/signup')).status, 200);
  assert.match((await request(app.base, '/signin')).text, /<label for="email">Email<\/label>/);
  const cookie = await signUp();
  assert.equal((await request(app.base, '/signin', { cookie })).location, '/groups');
  assert.equal((await request(app.base, '/signup', { cookie })).location, '/groups');
});

test('AC-2 a wrong password shows "Wrong email or password", sets no cookie and adds no session', async () => {
  await signUp();
  await pool.query('DELETE FROM auth_sessions');
  const res = await request(app.base, '/signin', { method: 'POST', form: { email: form.email, password: 'nope nope nope' } });
  assert.equal(res.status, 401);
  assert.match(res.text, /Wrong email or password/);
  assert.equal(res.cookie, null);
  assert.equal(await count(pool, 'auth_sessions'), 0);
});

test('AC-2 the email the person typed stays in the form after a failed sign-in, the password does not', async () => {
  const res = await request(app.base, '/signin', { method: 'POST', form: { email: 'x@example.com', password: 'secret value' } });
  assert.match(res.text, /value="x@example.com"/);
  assert.ok(!res.text.includes('secret value'));
});

test('AC-2 signing in and then out ends the session', async () => {
  await signUp();
  const signedIn = await request(app.base, '/signin', { method: 'POST', form: { email: form.email, password: form.password } });
  assert.equal(signedIn.status, 302);
  assert.equal((await request(app.base, '/groups', { cookie: signedIn.cookie })).status, 200);
  const out = await request(app.base, '/signout', { method: 'POST', cookie: signedIn.cookie });
  assert.equal(out.location, '/signin?notice=signedout');
  assert.equal((await request(app.base, '/groups', { cookie: signedIn.cookie })).location, '/signin');
  assert.match((await request(app.base, '/signin?notice=signedout')).text, /You have signed out/);
});

test('AC-3 a signed-out visitor who opens /groups/new or /groups is sent to the sign-in page', async () => {
  for (const path of ['/groups/new', '/groups']) {
    const res = await request(app.base, path);
    assert.equal(res.status, 302);
    assert.equal(res.location, '/signin');
  }
  assert.equal((await request(app.base, '/')).location, '/groups');
});

test('AC-3 a signed-out POST /api/groups returns 401 as JSON and adds no row', async () => {
  const res = await request(app.base, '/api/groups', { method: 'POST', json: { title: 'Sneaky group', capacity: 4 } });
  assert.equal(res.status, 401);
  assert.deepEqual(JSON.parse(res.text), { error: 'Sign in to continue' });
  assert.equal(await count(pool, 'groups'), 0);
});

test('AC-3 a signed-out form post to /groups goes to the sign-in page and adds no row', async () => {
  const res = await request(app.base, '/groups', { method: 'POST', form: { title: 'Sneaky group', capacity: '4' } });
  assert.equal(res.location, '/signin');
  assert.equal(await count(pool, 'groups'), 0);
});

test('AC-5 creating a group through the form shows it in the list with a success message', async () => {
  const cookie = await signUp();
  assert.equal((await request(app.base, '/groups/new', { cookie })).status, 200);
  const res = await request(app.base, '/groups', {
    method: 'POST',
    cookie,
    form: { title: 'Linear algebra', description: 'Weekly sets', capacity: '4', topics: 'Algebra, Exam prep' },
  });
  assert.equal(res.location, '/groups?notice=created');
  const list = await request(app.base, '/groups?notice=created', { cookie });
  assert.match(list.text, /Group created\./);
  assert.match(list.text, /Linear algebra/);
  assert.match(list.text, /1 of 4 places taken/);
  assert.equal(await count(pool, 'groups'), 1);
  assert.equal(await count(pool, 'memberships', `role = 'owner'`), 1);
  assert.equal(await count(pool, 'group_topics'), 2);
});

test('AC-5 an invalid form shows the problem, keeps what was typed and writes nothing', async () => {
  const cookie = await signUp();
  const res = await request(app.base, '/groups', { method: 'POST', cookie, form: { title: 'ab', capacity: '4', topics: 'Algebra' } });
  assert.equal(res.status, 400);
  assert.match(res.text, /Title must be 3 to 100 characters/);
  assert.match(res.text, /value="Algebra"/);
  assert.equal(await count(pool, 'groups'), 0);
});

test('AC-5 the API creates a group with 201 and lists it', async () => {
  const cookie = await signUp();
  const created = await request(app.base, '/api/groups', {
    method: 'POST',
    cookie,
    json: { title: 'Physics lab', capacity: 3, topics: ['Physics'] },
  });
  assert.equal(created.status, 201);
  assert.equal(JSON.parse(created.text).group.title, 'Physics lab');
  const list = JSON.parse((await request(app.base, '/api/groups?topic=physics', { cookie })).text);
  assert.deepEqual(list.groups.map((g) => g.title), ['Physics lab']);
});

test('AC-5 the API answers 400 with a sentence for bad input, never a stack trace', async () => {
  const cookie = await signUp();
  const res = await request(app.base, '/api/groups', { method: 'POST', cookie, json: { title: 'ab', capacity: 4 } });
  assert.equal(res.status, 400);
  assert.deepEqual(JSON.parse(res.text), { error: 'Title must be 3 to 100 characters' });
  const noBody = await request(app.base, '/api/groups', { method: 'POST', cookie });
  assert.equal(noBody.status, 400);
});

test('AC-4 the list page shows the empty state, then a group, and the topic filter narrows it', async () => {
  const cookie = await signUp();
  assert.match((await request(app.base, '/groups', { cookie })).text, /No open study groups yet/);
  await request(app.base, '/api/groups', { method: 'POST', cookie, json: { title: 'Algebra group', capacity: 3, topics: ['Algebra'] } });
  await request(app.base, '/api/groups', { method: 'POST', cookie, json: { title: 'Physics group', capacity: 3, topics: ['Physics'] } });
  const all = (await request(app.base, '/groups', { cookie })).text;
  assert.match(all, /Algebra group/);
  assert.match(all, /Physics group/);
  const filtered = (await request(app.base, '/groups?topic=Algebra', { cookie })).text;
  assert.match(filtered, /Algebra group/);
  assert.ok(!filtered.includes('Physics group'));
  assert.match((await request(app.base, '/groups?topic=Chemistry', { cookie })).text, /No open groups for this topic/);
});

test('AC-4 text from users is escaped in the page', async () => {
  const cookie = await signUp();
  await request(app.base, '/api/groups', { method: 'POST', cookie, json: { title: '<script>alert(1)</script>', capacity: 3 } });
  const text = (await request(app.base, '/groups', { cookie })).text;
  assert.ok(!text.includes('<script>alert(1)</script>'));
  assert.match(text, /&lt;script&gt;/);
});

test('an unexpected failure shows a generic sentence and no internals', async () => {
  const cookie = await signUp();
  const failing = await startApp({
    query: () => Promise.reject(new Error('connection refused to db.internal:5432')),
    connect: () => Promise.reject(new Error('connection refused to db.internal:5432')),
  });
  const log = console.error;
  console.error = () => {};
  try {
    const res = await request(failing.base, '/api/groups', { cookie });
    assert.equal(res.status, 500);
    assert.deepEqual(JSON.parse(res.text), { error: 'Something went wrong. Please try again.' });
  } finally {
    console.error = log;
    await failing.close();
  }
});

test('an unknown page is a 404 with a readable page', async () => {
  const res = await request(app.base, '/no-such-page');
  assert.equal(res.status, 404);
  assert.match(res.text, /That page does not exist\./);
  const api = await request(app.base, '/api/no-such-thing');
  assert.equal(api.status, 404);
  assert.deepEqual(JSON.parse(api.text), { error: 'That page does not exist.' });
});
