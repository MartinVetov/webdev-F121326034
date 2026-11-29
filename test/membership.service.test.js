'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb, count } = require('./helpers');
const { createAuthService } = require('../src/services/auth');
const { createGroupsService } = require('../src/services/groups');

let pool;
let auth;
let groups;
let ana; // owner of the group under test
let ben;
let cleo;
let group;

async function newUser(name) {
  const { user } = await auth.signUp({ email: `${name}@example.com`, password: 'correct horse', displayName: name });
  return user;
}

const members = (groupId = group.id) => count(pool, 'memberships', 'group_id = $1', [groupId]);

test.before(async () => {
  pool = await openDb();
  auth = createAuthService({ pool });
  groups = createGroupsService({ pool });
});
test.beforeEach(async () => {
  await resetDb(pool);
  [ana, ben, cleo] = [await newUser('Ana'), await newUser('Ben'), await newUser('Cleo')];
  group = await groups.createGroup(ana, { title: 'Linear algebra', capacity: 3, topics: ['Algebra'] });
});
test.after(() => pool.end());

test('AC-6 joining a group with a free place adds one membership and takes one free place', async () => {
  assert.equal(group.freePlaces, 2);
  const after = await groups.joinGroup(ben, group.id);
  assert.equal(after.freePlaces, 1);
  assert.equal(after.memberCount, 2);
  assert.equal(await members(), 2);
  assert.equal(await count(pool, 'memberships', `role = 'member' AND user_id = $1`, [ben.id]), 1);
});

test('AC-7 joining a full group is refused with "This group is full" and adds no row', async () => {
  await groups.joinGroup(ben, group.id);
  await groups.joinGroup(cleo, group.id);
  const dan = await newUser('Dan');
  await assert.rejects(groups.joinGroup(dan, group.id), { code: 'conflict', message: 'This group is full' });
  assert.equal(await members(), 3);
});

test('AC-8 joining a group you are already in is refused and leaves exactly one row', async () => {
  await groups.joinGroup(ben, group.id);
  await assert.rejects(groups.joinGroup(ben, group.id), { code: 'conflict', message: 'You are already in this group' });
  await assert.rejects(groups.joinGroup(ana, group.id), { code: 'conflict', message: 'You are already in this group' });
  assert.equal(await count(pool, 'memberships', 'group_id = $1 AND user_id = $2', [group.id, ben.id]), 1);
});

test('AC-23 when many people take the last places at once, no more than the capacity get in', async () => {
  const crowd = [];
  for (const name of ['P1', 'P2', 'P3', 'P4', 'P5', 'P6']) crowd.push(await newUser(name));
  // Open every connection first. With a cold pool the connections come up one after another,
  // each request finishes before the next starts, and the test would pass without any lock.
  const warm = await Promise.all(Array.from({ length: 5 }, () => pool.connect()));
  for (const client of warm) client.release();
  const results = await Promise.allSettled(crowd.map((user) => groups.joinGroup(user, group.id)));
  const won = results.filter((r) => r.status === 'fulfilled');
  const lost = results.filter((r) => r.status === 'rejected');
  assert.equal(won.length, 2, 'capacity 3 with the owner already in leaves exactly 2 places');
  assert.equal(lost.length, 4);
  for (const r of lost) assert.deepEqual([r.reason.code, r.reason.message], ['conflict', 'This group is full']);
  assert.equal(await members(), 3);
});

test('AC-22 a member who leaves gives the place back', async () => {
  await groups.joinGroup(ben, group.id);
  await groups.leaveGroup(ben, group.id);
  assert.equal(await members(), 1);
  assert.equal((await groups.getGroup(ana, group.id)).freePlaces, 2);
});

test('AC-22 leaving a group you are not in is refused', async () => {
  await assert.rejects(groups.leaveGroup(ben, group.id), { code: 'conflict', message: 'You are not in this group' });
});

test('AC-11 the owner cannot leave their own group and keeps their membership', async () => {
  await assert.rejects(groups.leaveGroup(ana, group.id), {
    code: 'conflict',
    message: 'Owners must delete the group instead',
  });
  assert.equal(await count(pool, 'memberships', `role = 'owner' AND user_id = $1`, [ana.id]), 1);
});

test('AC-9 a user who is not the owner cannot edit or delete the group, and nothing changes', async () => {
  await groups.joinGroup(ben, group.id);
  const input = { title: 'Hijacked title', capacity: 3, topics: ['Other'] };
  for (const user of [ben, cleo]) {
    await assert.rejects(groups.updateGroup(user, group.id, input), { code: 'forbidden' });
    await assert.rejects(groups.deleteGroup(user, group.id), { code: 'forbidden' });
  }
  const unchanged = await groups.getGroup(ana, group.id);
  assert.equal(unchanged.title, 'Linear algebra');
  assert.deepEqual(unchanged.topics, ['Algebra']);
  assert.equal(await count(pool, 'groups'), 1);
});

test('AC-9 the owner can edit the title, the places and the topics', async () => {
  const after = await groups.updateGroup(ana, group.id, { title: 'Abstract algebra', description: 'New', capacity: '5', topics: ['Groups', 'Rings'] });
  assert.equal(after.title, 'Abstract algebra');
  assert.equal(after.capacity, 5);
  assert.deepEqual(after.topics, ['Groups', 'Rings']);
  assert.equal(await count(pool, 'group_topics'), 2);
});

test('AC-9 the places cannot be set below the number of members', async () => {
  await groups.joinGroup(ben, group.id);
  await groups.joinGroup(cleo, group.id);
  await assert.rejects(groups.updateGroup(ana, group.id, { title: 'Linear algebra', capacity: 2 }), {
    code: 'invalid',
    message: 'Places cannot be fewer than the current members',
  });
  assert.equal((await groups.getGroup(ana, group.id)).capacity, 3);
});

test('AC-9 a failed edit leaves the old topics in place (one transaction)', async () => {
  await assert.rejects(groups.updateGroup(ana, group.id, { title: 'Linear algebra', capacity: 3, topics: ['ok', 'bad\u0000one'] }));
  assert.deepEqual((await groups.getGroup(ana, group.id)).topics, ['Algebra']);
});

test('AC-10 deleting a group removes the group, its memberships and its topic links', async () => {
  await groups.joinGroup(ben, group.id);
  const other = await groups.createGroup(ben, { title: 'Another group', capacity: 2, topics: ['Algebra'] });
  await groups.deleteGroup(ana, group.id);
  assert.equal(await count(pool, 'groups', 'id = $1', [group.id]), 0);
  assert.equal(await members(), 0);
  assert.equal(await count(pool, 'group_topics', 'group_id = $1', [group.id]), 0);
  assert.equal(await count(pool, 'groups', 'id = $1', [other.id]), 1, 'other groups are untouched');
  assert.equal(await count(pool, 'users'), 3, 'people are not deleted with a group');
});

test('AC-4 getGroup shows the members, the owner first, and what the viewer is in the group', async () => {
  await groups.joinGroup(ben, group.id);
  const seenByOwner = await groups.getGroup(ana, group.id);
  assert.deepEqual(seenByOwner.members.map((m) => [m.displayName, m.role]), [['Ana', 'owner'], ['Ben', 'member']]);
  assert.equal(seenByOwner.viewerRole, 'owner');
  assert.equal((await groups.getGroup(ben, group.id)).viewerRole, 'member');
  assert.equal((await groups.getGroup(cleo, group.id)).viewerRole, null);
});

test('AC-3 every membership action needs a signed-in user, and writes nothing', async () => {
  await assert.rejects(groups.getGroup(null, group.id), { code: 'unauthenticated' });
  await assert.rejects(groups.joinGroup(null, group.id), { code: 'unauthenticated' });
  await assert.rejects(groups.leaveGroup(null, group.id), { code: 'unauthenticated' });
  await assert.rejects(groups.updateGroup(null, group.id, { title: 'abc', capacity: 3 }), { code: 'unauthenticated' });
  await assert.rejects(groups.deleteGroup(null, group.id), { code: 'unauthenticated' });
  assert.equal(await members(), 1);
});

test('a group that does not exist, or an id that cannot be one, is not found', async () => {
  for (const id of [999999, 0, -3, 1.5, NaN, 2 ** 60]) {
    await assert.rejects(groups.getGroup(ana, id), { code: 'not_found', message: 'Group not found' });
    await assert.rejects(groups.joinGroup(ana, id), { code: 'not_found' });
    await assert.rejects(groups.leaveGroup(ana, id), { code: 'not_found' });
    await assert.rejects(groups.deleteGroup(ana, id), { code: 'not_found' });
  }
  await assert.rejects(groups.updateGroup(ana, 999999, { title: 'abc', capacity: 3 }), { code: 'not_found' });
});
