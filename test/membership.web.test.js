'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb, count, startApp, request } = require('./helpers');

let pool;
let app;
let ana; // owner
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
  const created = await request(app.base, '/api/groups', {
    method: 'POST',
    cookie: ana,
    json: { title: 'Linear algebra', capacity: 3, topics: ['Algebra'] },
  });
  groupId = JSON.parse(created.text).group.id;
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
const members = () => count(pool, 'memberships', 'group_id = $1', [groupId]);

test('AC-6 joining through the page shows "You joined this group" and one place fewer free', async () => {
  assert.match((await page(`/groups/${groupId}`, ben)).text, /1 of 3 places taken\s+\(2 free\)/);
  const res = await post(`/groups/${groupId}/join`, ben);
  assert.equal(res.location, `/groups/${groupId}?notice=joined`);
  const after = await page(res.location, ben);
  assert.match(after.text, /You joined this group\./);
  assert.match(after.text, /2 of 3 places taken\s+\(1 free\)/);
  assert.match(after.text, /Leave this group/);
  assert.equal(await members(), 2);
});

test('AC-7 joining a full group shows "This group is full" with status 409 and adds no row', async () => {
  await post(`/groups/${groupId}/join`, ben);
  const cleo = await signUp('Cleo');
  await post(`/groups/${groupId}/join`, cleo);
  const dan = await signUp('Dan');
  const res = await post(`/groups/${groupId}/join`, dan);
  assert.equal(res.status, 409);
  assert.match(res.text, /This group is full/);
  assert.equal(await members(), 3);
  const full = await page(`/groups/${groupId}`, dan);
  assert.match(full.text, /This group is full\./);
  assert.ok(!full.text.includes('Join this group'));
  const api = await request(app.base, `/api/groups/${groupId}/members`, { method: 'POST', cookie: dan });
  assert.equal(api.status, 409);
  assert.deepEqual(JSON.parse(api.text), { error: 'This group is full' });
});

test('AC-8 joining twice gives 409 and one row, on the page and in the API', async () => {
  await post(`/groups/${groupId}/join`, ben);
  const again = await post(`/groups/${groupId}/join`, ben);
  assert.equal(again.status, 409);
  assert.match(again.text, /You are already in this group/);
  const api = await request(app.base, `/api/groups/${groupId}/members`, { method: 'POST', cookie: ben });
  assert.equal(api.status, 409);
  assert.equal(await count(pool, 'memberships', 'user_id = (SELECT id FROM users WHERE email = $1)', ['ben@example.com']), 1);
});

test('AC-6 joining through the API answers 201 with the group', async () => {
  const res = await request(app.base, `/api/groups/${groupId}/members`, { method: 'POST', cookie: ben });
  assert.equal(res.status, 201);
  assert.equal(JSON.parse(res.text).group.freePlaces, 1);
});

test('AC-22 leaving shows "You left the group" and gives the place back', async () => {
  await post(`/groups/${groupId}/join`, ben);
  const res = await post(`/groups/${groupId}/leave`, ben);
  assert.equal(res.location, '/groups?notice=left');
  const list = await page(res.location, ben);
  assert.match(list.text, /You left the group\./);
  assert.match(list.text, /1 of 3 places taken\s+\(2 free\)/);
  assert.equal(await members(), 1);
  const api = await request(app.base, `/api/groups/${groupId}/members/me`, { method: 'DELETE', cookie: ben });
  assert.equal(api.status, 409, 'leaving twice is a conflict');
});

test('AC-22 leaving through the API answers 204', async () => {
  await post(`/groups/${groupId}/join`, ben);
  const res = await request(app.base, `/api/groups/${groupId}/members/me`, { method: 'DELETE', cookie: ben });
  assert.equal(res.status, 204);
  assert.equal(await members(), 1);
});

test('AC-11 the owner gets 409 "Owners must delete the group instead" and keeps the membership', async () => {
  const res = await post(`/groups/${groupId}/leave`, ana);
  assert.equal(res.status, 409);
  assert.match(res.text, /Owners must delete the group instead/);
  const api = await request(app.base, `/api/groups/${groupId}/members/me`, { method: 'DELETE', cookie: ana });
  assert.equal(api.status, 409);
  assert.equal(await members(), 1);
});

test('AC-9 a non-owner gets 403 when editing or deleting, on pages and in the API, and nothing changes', async () => {
  const edit = { title: 'Hijacked', capacity: '3', topics: 'x' };
  assert.equal((await page(`/groups/${groupId}/edit`, ben)).status, 403);
  const editRes = await post(`/groups/${groupId}/edit`, ben, edit);
  assert.equal(editRes.status, 403);
  assert.match(editRes.text, /Only the owner can change this group/);
  assert.equal((await post(`/groups/${groupId}/delete`, ben)).status, 403);
  const patch = await request(app.base, `/api/groups/${groupId}`, { method: 'PATCH', cookie: ben, json: { title: 'Hijacked', capacity: 3 } });
  assert.equal(patch.status, 403);
  assert.deepEqual(JSON.parse(patch.text), { error: 'Only the owner can change this group' });
  assert.equal((await request(app.base, `/api/groups/${groupId}`, { method: 'DELETE', cookie: ben })).status, 403);
  assert.match((await page(`/groups/${groupId}`, ana)).text, /Linear algebra/);
  assert.equal(await count(pool, 'groups'), 1);
});

test('AC-9 the owner edits the group through the page and the API', async () => {
  const editPage = await page(`/groups/${groupId}/edit`, ana);
  assert.equal(editPage.status, 200);
  assert.match(editPage.text, /value="Linear algebra"/);
  assert.match(editPage.text, /value="Algebra"/);
  const saved = await post(`/groups/${groupId}/edit`, ana, { title: 'Abstract algebra', capacity: '4', topics: 'Groups, Rings' });
  assert.equal(saved.location, `/groups/${groupId}?notice=updated`);
  const shown = await page(saved.location, ana);
  assert.match(shown.text, /Group updated\./);
  assert.match(shown.text, /Abstract algebra/);
  const patch = await request(app.base, `/api/groups/${groupId}`, { method: 'PATCH', cookie: ana, json: { title: 'Final title', capacity: 5 } });
  assert.equal(patch.status, 200);
  assert.equal(JSON.parse(patch.text).group.title, 'Final title');
});

test('AC-9 an invalid edit shows the problem, keeps what was typed and changes nothing', async () => {
  const res = await post(`/groups/${groupId}/edit`, ana, { title: 'ab', capacity: '3', topics: 'Kept topic' });
  assert.equal(res.status, 400);
  assert.match(res.text, /Title must be 3 to 100 characters/);
  assert.match(res.text, /value="Kept topic"/);
  assert.match((await page(`/groups/${groupId}`, ana)).text, /Linear algebra/);
});

test('AC-10 the owner deletes the group: it leaves the list and every related row is gone', async () => {
  await post(`/groups/${groupId}/join`, ben);
  const res = await post(`/groups/${groupId}/delete`, ana);
  assert.equal(res.location, '/groups?notice=deleted');
  const list = await page(res.location, ana);
  assert.match(list.text, /Group deleted\./);
  assert.match(list.text, /No open study groups yet/);
  assert.equal(await count(pool, 'groups'), 0);
  assert.equal(await count(pool, 'memberships'), 0);
  assert.equal(await count(pool, 'group_topics'), 0);
  assert.equal((await page(`/groups/${groupId}`, ana)).status, 404);
});

test('AC-10 the owner deletes through the API and gets 204', async () => {
  const res = await request(app.base, `/api/groups/${groupId}`, { method: 'DELETE', cookie: ana });
  assert.equal(res.status, 204);
  assert.equal(await count(pool, 'groups'), 0);
});

test('AC-4 the group page lists the members and the API returns them with the viewer role', async () => {
  await post(`/groups/${groupId}/join`, ben);
  const text = (await page(`/groups/${groupId}`, ana)).text;
  assert.match(text, /Ana[^<]*<span class="chips-inline">owner<\/span>/);
  assert.match(text, /Ben/);
  assert.match(text, /Edit group/);
  const api = JSON.parse((await request(app.base, `/api/groups/${groupId}`, { cookie: ben })).text).group;
  assert.equal(api.viewerRole, 'member');
  assert.equal(api.members.length, 2);
});

test('AC-3 a signed-out visitor is sent to sign-in for group pages and gets 401 from the API', async () => {
  for (const path of [`/groups/${groupId}`, `/groups/${groupId}/edit`]) {
    assert.equal((await page(path)).location, '/signin');
  }
  for (const path of [`/groups/${groupId}/join`, `/groups/${groupId}/leave`, `/groups/${groupId}/delete`, `/groups/${groupId}/edit`]) {
    const res = await post(path);
    assert.equal(res.location, '/signin', path);
  }
  const join = await request(app.base, `/api/groups/${groupId}/members`, { method: 'POST' });
  assert.equal(join.status, 401);
  assert.equal(await members(), 1);
});

test('a missing group or a bad id is a readable 404', async () => {
  for (const id of ['999999', 'abc', '0']) {
    const res = await page(`/groups/${id}`, ana);
    assert.equal(res.status, 404, id);
    assert.match(res.text, /Group not found/);
  }
  assert.equal((await post('/groups/999999/join', ana)).status, 404);
  assert.equal((await request(app.base, '/api/groups/999999', { cookie: ana })).status, 404);
});
