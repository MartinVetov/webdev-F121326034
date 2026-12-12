'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb, startApp, request } = require('./helpers');

let pool;
let app;
let answer; // what the fake model does for the current test
let cookie;
let ownerCookie;

test.before(async () => {
  pool = await openDb();
  const model = { suggest: (input) => answer(input) };
  app = await startApp(pool, { model, modelTimeoutMs: 100 });
});
test.beforeEach(async (t) => {
  t.mock.method(console, 'warn', () => {});
  await resetDb(pool);
  cookie = (await signUp('Maya')).cookie;
  ownerCookie = (await signUp('Orlin')).cookie;
  answer = () => '{"suggestions":[]}';
});
test.after(async () => {
  await app.close();
  await pool.end();
});

const signUp = (name) =>
  request(app.base, '/signup', { method: 'POST', form: { displayName: name, email: `${name.toLowerCase()}@example.com`, password: 'correct horse' } });
const post = (path, form, c = cookie) => request(app.base, path, { method: 'POST', cookie: c, form });
const json = (path, method, body, c = cookie) => request(app.base, path, { method, cookie: c, json: body });

async function makeGroup(title, topics) {
  const res = await json('/api/groups', 'POST', { title, capacity: 4, topics }, ownerCookie);
  return JSON.parse(res.text).group;
}

test('AC-15 the suggestions page shows each group labelled "Suggested by AI" with its reason, escaped', async () => {
  const group = await makeGroup('Algebra night', ['Algebra']);
  answer = () => JSON.stringify({ suggestions: [{ groupId: group.id, reason: '<b>Great</b> fit' }] });
  await post('/suggestions/interests', { topics: 'Algebra' });
  const res = await post('/suggestions');
  assert.equal(res.status, 200);
  assert.match(res.text, /Suggested by AI/);
  assert.match(res.text, /Algebra night/);
  assert.match(res.text, /&lt;b&gt;Great&lt;\/b&gt; fit/);
  assert.ok(!res.text.includes('<b>Great</b>'));
  assert.ok(!res.text.includes('Suggested by topic match'));
});

test('AC-16 an invented id is not shown and the page does not show an error', async () => {
  const group = await makeGroup('Algebra night', ['Algebra']);
  answer = () => JSON.stringify({ suggestions: [{ groupId: 987654, reason: 'ghost' }, { groupId: group.id, reason: 'real' }] });
  await post('/suggestions/interests', { topics: 'Algebra' });
  const res = await post('/suggestions');
  assert.equal(res.status, 200);
  assert.match(res.text, /Algebra night/);
  assert.ok(!res.text.includes('ghost'));
  assert.ok(!res.text.includes('role="alert"'));
});

test('AC-17 when the model fails the page answers 200 with "Suggested by topic match"', async () => {
  await makeGroup('Algebra night', ['Algebra']);
  await post('/suggestions/interests', { topics: 'Algebra' });
  for (const failure of [() => Promise.reject(new Error('Gemini answered 429')), () => 'not json', () => new Promise(() => {})]) {
    answer = failure;
    const res = await post('/suggestions');
    assert.equal(res.status, 200);
    assert.match(res.text, /Suggested by topic match/);
    assert.match(res.text, /Shares your topics: Algebra/);
    assert.ok(!res.text.includes('Suggested by AI'));
    assert.match(res.text, /role="status">The AI could not suggest groups right now, so these are matched by shared topics instead\./);
  }
  answer = () => JSON.stringify({ suggestions: [] });
  const noneFits = await post('/suggestions');
  assert.ok(!noneFits.text.includes('could not suggest'), 'an answer that nothing fits is not shown as a failure');
});

test('AC-17 the page works with no model configured', async () => {
  const plain = await startApp(pool);
  try {
    await makeGroup('Algebra night', ['Algebra']);
    const c = (await request(plain.base, '/signin', { method: 'POST', form: { email: 'maya@example.com', password: 'correct horse' } })).cookie;
    await request(plain.base, '/suggestions/interests', { method: 'POST', cookie: c, form: { topics: 'Algebra' } });
    const res = await request(plain.base, '/suggestions', { method: 'POST', cookie: c });
    assert.equal(res.status, 200);
    assert.match(res.text, /Suggested by topic match/);
    assert.match(res.text, /AI suggestions are switched off/);
  } finally {
    await plain.close();
  }
});

test('AC-17 with no topics saved the page asks for one, and with no match it says so', async () => {
  await makeGroup('Cooking club', ['Food']);
  assert.match((await post('/suggestions')).text, /Add at least one topic above/);
  await post('/suggestions/interests', { topics: 'Chemistry' });
  assert.match((await post('/suggestions')).text, /No open group matches your topics yet/);
});

test('the page shows the saved topics and a saved message', async () => {
  const saved = await post('/suggestions/interests', { topics: 'Physics, Algebra' });
  assert.equal(saved.location, '/suggestions?notice=interests');
  const page = await request(app.base, saved.location, { cookie });
  assert.match(page.text, /Your topics were saved\./);
  assert.match(page.text, /value="Algebra, Physics"/);
});

test('too many topics shows the problem with status 400 and keeps what was typed', async () => {
  const typed = Array.from({ length: 9 }, (_, i) => `t${i}`).join(', ');
  const res = await post('/suggestions/interests', { topics: typed });
  assert.equal(res.status, 400);
  assert.match(res.text, /Use at most 8 topics/);
  assert.match(res.text, /value="t0, t1/);
});

test('AC-3 signed-out visitors are sent to sign-in and the API says 401', async () => {
  assert.equal((await request(app.base, '/suggestions')).location, '/signin');
  assert.equal((await request(app.base, '/suggestions', { method: 'POST' })).location, '/signin');
  assert.equal((await request(app.base, '/suggestions/interests', { method: 'POST', form: { topics: 'a' } })).location, '/signin');
  for (const [method, path] of [['GET', '/api/me/topics'], ['PUT', '/api/me/topics'], ['POST', '/api/suggestions']]) {
    assert.equal((await request(app.base, path, { method })).status, 401, `${method} ${path}`);
  }
});

test('the API reads and replaces topics and returns the suggestions with their source', async () => {
  const group = await makeGroup('Algebra night', ['Algebra']);
  const put = await json('/api/me/topics', 'PUT', { topics: ['Algebra'] });
  assert.deepEqual(JSON.parse(put.text), { topics: ['Algebra'] });
  assert.deepEqual(JSON.parse((await request(app.base, '/api/me/topics', { cookie })).text), { topics: ['Algebra'] });
  answer = () => JSON.stringify([{ groupId: group.id, reason: 'fits' }]);
  const body = JSON.parse((await json('/api/suggestions', 'POST')).text);
  assert.equal(body.source, 'ai');
  assert.equal(body.suggestions[0].group.title, 'Algebra night');
  assert.equal((await json('/api/me/topics', 'PUT', {})).status, 200, 'an empty body clears the topics');
  assert.equal((await json('/api/me/topics', 'PUT', { topics: Array.from({ length: 9 }, (_, i) => `t${i}`) })).status, 400);
});
