'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb, count } = require('./helpers');
const { createAuthService } = require('../src/services/auth');
const { createGroupsService } = require('../src/services/groups');

let pool;
let auth;
let groups;
let ana;
let ben;

test.before(async () => {
  pool = await openDb();
  auth = createAuthService({ pool });
  groups = createGroupsService({ pool });
});
test.beforeEach(async () => {
  await resetDb(pool);
  ana = (await auth.signUp({ email: 'ana@example.com', password: 'correct horse', displayName: 'Ana' })).user;
  ben = (await auth.signUp({ email: 'ben@example.com', password: 'battery staple', displayName: 'Ben' })).user;
});
test.after(() => pool.end());

test('AC-5 creating a group adds the group, an owner membership and its topic links', async () => {
  const group = await groups.createGroup(ana, {
    title: 'Linear algebra',
    description: 'Weekly problem sets',
    capacity: '4',
    topics: ['Algebra', 'Exam prep'],
  });
  assert.equal(group.title, 'Linear algebra');
  assert.equal(group.ownerName, 'Ana');
  assert.equal(group.capacity, 4);
  assert.equal(group.memberCount, 1);
  assert.equal(group.freePlaces, 3);
  assert.deepEqual(group.topics, ['Algebra', 'Exam prep']);
  assert.equal(await count(pool, 'groups'), 1);
  assert.equal(await count(pool, 'memberships', `role = 'owner' AND user_id = $1`, [ana.id]), 1);
  assert.equal(await count(pool, 'group_topics'), 2);
});

test('AC-5 topics are shared between groups and matched without regard to case', async () => {
  await groups.createGroup(ana, { title: 'Group one', capacity: 3, topics: ['Algebra', 'algebra', ' ALGEBRA '] });
  await groups.createGroup(ben, { title: 'Group two', capacity: 3, topics: ['algebra'] });
  assert.equal(await count(pool, 'topics'), 1);
  assert.equal(await count(pool, 'group_topics'), 2);
});

test('AC-5 a group with no topics and no description is allowed', async () => {
  const group = await groups.createGroup(ana, { title: 'Just a title', capacity: 2 });
  assert.deepEqual(group.topics, []);
  assert.equal(group.description, '');
});

test('AC-5 bad input is refused and nothing is written', async () => {
  const ok = { title: 'A fine title', capacity: 4 };
  const bad = [
    [{ ...ok, title: 'ab' }, /Title/],
    [{ ...ok, title: 'x'.repeat(101) }, /Title/],
    [{ ...ok, title: undefined }, /Title/],
    [{ ...ok, description: 'x'.repeat(1001) }, /Description/],
    [{ ...ok, capacity: 1 }, /Places/],
    [{ ...ok, capacity: 51 }, /Places/],
    [{ ...ok, capacity: 2.5 }, /Places/],
    [{ ...ok, capacity: 'many' }, /Places/],
    [{ ...ok, capacity: undefined }, /Places/],
    [{ ...ok, topics: Array.from({ length: 9 }, (_, i) => `topic ${i}`) }, /at most 8/],
    [{ ...ok, topics: ['x'.repeat(41)] }, /40 characters/],
  ];
  for (const [input, message] of bad) {
    await assert.rejects(groups.createGroup(ana, input), (err) => err.code === 'invalid' && message.test(err.message));
  }
  assert.equal(await count(pool, 'groups'), 0);
  assert.equal(await count(pool, 'topics'), 0);
});

test('AC-5 a failure half way through leaves no group behind (one transaction)', async () => {
  // Capacity passes the service check but a topic name that Postgres rejects fails inside
  // the transaction: a NUL character is not allowed in text.
  await assert.rejects(groups.createGroup(ana, { title: 'Half done', capacity: 4, topics: ['Fine', 'bad\u0000topic'] }));
  assert.equal(await count(pool, 'groups'), 0);
  assert.equal(await count(pool, 'memberships'), 0);
  assert.equal(await count(pool, 'topics'), 0);
});

test('AC-3 a signed-out caller cannot create or list groups, and no row is added', async () => {
  await assert.rejects(groups.createGroup(null, { title: 'Sneaky', capacity: 4 }), { code: 'unauthenticated' });
  await assert.rejects(groups.listOpenGroups(null, {}), { code: 'unauthenticated' });
  assert.equal(await count(pool, 'groups'), 0);
});

test('AC-4 the list shows groups with a free place, newest first', async () => {
  await groups.createGroup(ana, { title: 'Older group', capacity: 3 });
  await groups.createGroup(ben, { title: 'Newer group', capacity: 3 });
  const list = await groups.listOpenGroups(ana, {});
  assert.deepEqual(list.map((g) => g.title), ['Newer group', 'Older group']);
});

test('AC-4 a full group is not in the list', async () => {
  const group = await groups.createGroup(ana, { title: 'Tiny group', capacity: 2 });
  await groups.createGroup(ana, { title: 'Roomy group', capacity: 5 });
  await pool.query(`INSERT INTO memberships (group_id, user_id, role) VALUES ($1, $2, 'member')`, [group.id, ben.id]);
  const list = await groups.listOpenGroups(ana, {});
  assert.deepEqual(list.map((g) => g.title), ['Roomy group']);
});

test('AC-4 the topic filter shows only groups tagged with that topic, ignoring case and spaces', async () => {
  await groups.createGroup(ana, { title: 'Algebra group', capacity: 3, topics: ['Algebra'] });
  await groups.createGroup(ana, { title: 'Physics group', capacity: 3, topics: ['Physics'] });
  await groups.createGroup(ana, { title: 'Untagged group', capacity: 3 });
  assert.deepEqual((await groups.listOpenGroups(ben, { topic: ' algebra ' })).map((g) => g.title), ['Algebra group']);
  assert.equal((await groups.listOpenGroups(ben, { topic: 'Chemistry' })).length, 0);
  assert.equal((await groups.listOpenGroups(ben, { topic: '' })).length, 3);
  assert.equal((await groups.listOpenGroups(ben, { topic: undefined })).length, 3);
});
