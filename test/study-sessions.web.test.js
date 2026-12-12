'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb, count, startApp, request } = require('./helpers');

const DAY = 24 * 60 * 60 * 1000;
function sofia(date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Sofia', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
const inFuture = (ms) => sofia(new Date(Date.now() + ms));

let pool;
let app;
let ana; // owner
let ben; // member
let cleo; // not in the group
let groupId;

test.before(async () => {
  pool = await openDb();
  app = await startApp(pool);
});
test.beforeEach(async () => {
  await resetDb(pool);
  ana = await signUp('Ana');
  ben = await signUp('Ben');
  cleo = await signUp('Cleo');
  const created = await request(app.base, '/api/groups', { method: 'POST', cookie: ana, json: { title: 'Linear algebra', capacity: 3, topics: ['Algebra'] } });
  groupId = JSON.parse(created.text).group.id;
  await request(app.base, `/api/groups/${groupId}/members`, { method: 'POST', cookie: ben });
});
test.after(async () => {
  await app.close();
  await pool.end();
});

async function signUp(name) {
  const res = await request(app.base, '/signup', {
    method: 'POST',
    form: { displayName: name, email: `${name.toLowerCase()}@example.com`, password: 'correct horse' },
  });
  return res.cookie;
}
const post = (path, cookie, form) => request(app.base, path, { method: 'POST', cookie, form });
const page = (path, cookie) => request(app.base, path, { cookie });
const sessions = () => count(pool, 'study_sessions');
const form = (extra = {}) => ({ startsAt: inFuture(2 * DAY), durationMinutes: '90', location: 'Library, room 2', note: '', ...extra });

test('AC-24 the owner plans a session on the group page; members see it there and in "Your next sessions"', async () => {
  const owner = await page(`/groups/${groupId}`, ana);
  assert.match(owner.text, /No sessions planned yet\. Plan the first one below\./);
  assert.match(owner.text, /<summary>Plan a session<\/summary>/);
  assert.match(owner.text, /<label for="startsAt">Date and time<\/label>/);

  const res = await post(`/groups/${groupId}/sessions`, ana, form({ note: 'Bring old exams' }));
  assert.deepEqual([res.status, res.location], [302, `/groups/${groupId}?notice=scheduled#sessions`]);
  assert.equal(await sessions(), 1);

  const seen = await page(`/groups/${groupId}?notice=scheduled`, ben);
  assert.match(seen.text, /role="status">Session planned\./);
  assert.match(seen.text, /<h2 id="sessions-title">Upcoming sessions<\/h2>/);
  assert.match(seen.text, /<time datetime="[^"]+Z">\w{3} \d{1,2} \w{3}, \d{2}:\d{2}–\d{2}:\d{2}<\/time>/);
  assert.match(seen.text, /Library, room 2/);
  assert.match(seen.text, /Bring old exams/);
  assert.ok(!seen.text.includes('Plan a session'), 'members do not get the form');
  assert.ok(!seen.text.includes('Cancel session'), 'members cannot cancel');

  const list = await page('/groups', ben);
  assert.match(list.text, /<h2 id="my-sessions-title">Your next sessions<\/h2>/);
  assert.match(list.text, new RegExp(`<a href="/groups/${groupId}#sessions">Linear algebra</a>`));
  assert.ok(!(await page('/groups', cleo)).text.includes('Your next sessions'), 'not shown to someone outside the group');
});

test('AC-24 a meeting link is shown as a link that opens safely; other places as text', async () => {
  await post(`/groups/${groupId}/sessions`, ana, form({ location: 'https://meet.example.com/abc' }));
  await post(`/groups/${groupId}/sessions`, ana, form({ startsAt: inFuture(3 * DAY), location: '<b>Room 5</b>' }));
  const text = (await page(`/groups/${groupId}`, ben)).text;
  assert.match(text, /<a href="https:\/\/meet\.example\.com\/abc" rel="noopener noreferrer" target="_blank">/);
  assert.match(text, /&lt;b&gt;Room 5&lt;\/b&gt;/);
});

test('AC-25 someone who is not the owner cannot plan or cancel a session, on the page or through the API', async () => {
  for (const cookie of [ben, cleo]) {
    const res = await post(`/groups/${groupId}/sessions`, cookie, form());
    assert.equal(res.status, 403);
    assert.match(res.text, /Only the owner can plan sessions for this group/);
  }
  const api = await request(app.base, `/api/groups/${groupId}/sessions`, { method: 'POST', cookie: ben, json: form() });
  assert.deepEqual([api.status, JSON.parse(api.text)], [403, { error: 'Only the owner can plan sessions for this group' }]);
  assert.equal(await sessions(), 0);

  await post(`/groups/${groupId}/sessions`, ana, form());
  const { rows } = await pool.query('SELECT id FROM study_sessions');
  assert.equal((await post(`/groups/${groupId}/sessions/${rows[0].id}/cancel`, ben)).status, 403);
  assert.equal((await request(app.base, `/api/sessions/${rows[0].id}`, { method: 'DELETE', cookie: cleo })).status, 403);
  assert.equal(await sessions(), 1);
});

test('AC-26 a wrong time or place keeps the form open, says what to fix and keeps what was typed', async () => {
  const res = await post(`/groups/${groupId}/sessions`, ana, form({ startsAt: inFuture(-DAY), location: 'Room 9' }));
  assert.equal(res.status, 400);
  assert.match(res.text, /<details class="plan-session" open>/);
  assert.match(res.text, /role="alert">Choose a time in the future</);
  assert.match(res.text, /value="Room 9"/);
  const api = await request(app.base, `/api/groups/${groupId}/sessions`, { method: 'POST', cookie: ana, json: form({ durationMinutes: 5 }) });
  assert.deepEqual([api.status, JSON.parse(api.text).error], [400, 'Length must be a whole number of minutes from 15 to 480']);
  assert.equal(await sessions(), 0);
});

test('AC-27 the owner cancels a session from the page; it is gone for everyone', async () => {
  await post(`/groups/${groupId}/sessions`, ana, form());
  const owner = await page(`/groups/${groupId}`, ana);
  const action = owner.text.match(/action="(\/groups\/\d+\/sessions\/\d+\/cancel)"/)[1];
  const res = await post(action, ana);
  assert.deepEqual([res.status, res.location], [302, `/groups/${groupId}?notice=cancelled#sessions`]);
  assert.equal(await sessions(), 0);
  assert.match((await page(`/groups/${groupId}?notice=cancelled`, ben)).text, /Session cancelled\.[\s\S]*No sessions planned yet\. The owner plans them here\./);
});

test('the JSON API: plan, list, my sessions, cancel', async () => {
  const created = await request(app.base, `/api/groups/${groupId}/sessions`, { method: 'POST', cookie: ana, json: form() });
  assert.equal(created.status, 201);
  const session = JSON.parse(created.text).session;
  assert.equal(session.location, 'Library, room 2');
  const list = JSON.parse((await page(`/api/groups/${groupId}/sessions`, cleo)).text).sessions;
  assert.deepEqual(list.map((s) => s.id), [session.id]);
  const mine = JSON.parse((await page('/api/me/sessions', ben)).text).sessions;
  assert.deepEqual(mine.map((s) => s.groupTitle), ['Linear algebra']);
  assert.equal((await page('/api/me/sessions')).status, 401);
  assert.equal((await request(app.base, `/api/sessions/${session.id}`, { method: 'DELETE', cookie: ana })).status, 204);
  assert.equal((await request(app.base, `/api/sessions/${session.id}`, { method: 'DELETE', cookie: ana })).status, 404);
});
