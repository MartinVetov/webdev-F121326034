'use strict';

// How forms behave when something is wrong, and the confirm step before actions that cannot
// be undone. These are usability rules, not acceptance criteria, so the titles have no AC id.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb, startApp, request } = require('./helpers');
const { AppError } = require('../src/services/errors');

let pool;
let app;
let ana;
let ben;
let groupId;

test.before(async () => {
  pool = await openDb();
  app = await startApp(pool);
});
test.beforeEach(async () => {
  await resetDb(pool);
  ana = await signUp('Ana');
  ben = await signUp('Ben');
  const created = await request(app.base, '/api/groups', { method: 'POST', cookie: ana, json: { title: 'Linear algebra', capacity: 3, topics: ['Algebra'] } });
  groupId = JSON.parse(created.text).group.id;
});
test.after(async () => {
  await app.close();
  await pool.end();
});

async function signUp(name) {
  const res = await request(app.base, '/signup', { method: 'POST', form: { displayName: name, email: `${name.toLowerCase()}@example.com`, password: 'correct horse' } });
  return res.cookie;
}
const post = (path, cookie, form) => request(app.base, path, { method: 'POST', cookie, form });
const tag = (html, id) => html.match(new RegExp(`<(?:input|textarea)[^>]*id="${id}"[^>]*>`))[0];

test('an error names its field: the field is marked invalid, described by the error and focused', async () => {
  const res = await post('/groups', ana, { title: 'Ab', capacity: '4', topics: '' });
  assert.equal(res.status, 400);
  assert.match(res.text, /<p id="form-error" class="message message-error" role="alert">Title must be 3 to 100 characters<\/p>/);
  const title = tag(res.text, 'title');
  assert.match(title, /aria-invalid="true"/);
  assert.match(title, /aria-describedby="form-error"/);
  assert.match(title, /autofocus/);
  assert.ok(!tag(res.text, 'capacity').includes('aria-invalid'), 'only the field the error is about');
  assert.match(tag(res.text, 'capacity'), /aria-describedby="capacity-hint"/, 'a hint stays linked');
});

test('a field with a hint is described by the error and the hint together', async () => {
  const res = await post('/groups', ana, { title: 'Algebra', capacity: '99', topics: '' });
  assert.match(tag(res.text, 'capacity'), /aria-describedby="form-error capacity-hint" aria-invalid="true" autofocus/);
  const signup = await post('/signup', null, { displayName: 'Cleo', email: 'cleo@example.com', password: 'short' });
  assert.match(tag(signup.text, 'password'), /aria-describedby="form-error password-hint" aria-invalid="true"/);
  const taken = await post('/signup', null, { displayName: 'Ana 2', email: 'ana@example.com', password: 'correct horse' });
  assert.match(tag(taken.text, 'email'), /aria-invalid="true"/);
});

test('a session error marks the session field it is about', async () => {
  const res = await post(`/groups/${groupId}/sessions`, ana, { startsAt: '2027-01-15T18:00', durationMinutes: '5', location: 'Room 1' });
  assert.equal(res.status, 400);
  assert.match(res.text, /<p id="session-error"[^>]*role="alert">Length must be a whole number of minutes from 15 to 480<\/p>/);
  assert.match(tag(res.text, 'durationMinutes'), /aria-describedby="session-error" aria-invalid="true" autofocus/);
  assert.ok(!tag(res.text, 'startsAt').includes('aria-invalid'));
});

test('a topics error on the suggestions page marks the topics field', async () => {
  const res = await post('/suggestions/interests', ana, { topics: 'a,b,c,d,e,f,g,h,i' });
  assert.match(tag(res.text, 'topics'), /aria-describedby="form-error topics-hint" aria-invalid="true"/);
});

test('leaving a group and cancelling a session ask first', async () => {
  await request(app.base, `/api/groups/${groupId}/members`, { method: 'POST', cookie: ben });
  const member = await request(app.base, `/groups/${groupId}`, { cookie: ben });
  assert.match(member.text, /<details class="confirm">\s*<summary[^>]*>Leave this group<\/summary>[\s\S]*Yes, leave the group/);
  await post(`/groups/${groupId}/sessions`, ana, { startsAt: '2027-06-01T18:00', durationMinutes: '60', location: 'Room 1' });
  const owner = await request(app.base, `/groups/${groupId}`, { cookie: ana });
  assert.match(owner.text, /<summary class="danger-link">Cancel session<span class="visually-hidden"> on [^<]+<\/span><\/summary>[\s\S]*Yes, cancel it/);
});

test('an error page has a heading that says what happened', async () => {
  const missing = await request(app.base, '/nope', { cookie: ana });
  assert.equal(missing.status, 404);
  assert.match(missing.text, /<h1>Page not found<\/h1>/);
  assert.match(missing.text, /<title>Page not found · Study Groups<\/title>/);
  const forbidden = await request(app.base, `/groups/${groupId}/edit`, { cookie: ben });
  assert.equal(forbidden.status, 403);
  assert.match(forbidden.text, /<h1>You cannot do that<\/h1>/);
});

test('an AppError carries the field it is about, or none', () => {
  assert.equal(new AppError('invalid', 'x', { field: 'title' }).field, 'title');
  assert.equal(new AppError('conflict', 'x').field, null);
});
