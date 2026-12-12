'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb, count } = require('./helpers');
const { createContainer } = require('../src/container');
const { createStudySessionsService } = require('../src/services/study-sessions');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// The wall-clock time in Sofia for an instant, as a datetime-local field would send it.
function sofia(date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Sofia', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
const inFuture = (ms) => sofia(new Date(Date.now() + ms));

let pool;
let services;
let owner;
let member;
let stranger;
let group;

test.before(async () => {
  pool = await openDb();
  services = createContainer(pool).services;
});
test.beforeEach(async () => {
  await resetDb(pool);
  const make = async (name) => (await services.auth.signUp({ email: `${name}@example.com`, password: 'correct horse', displayName: name })).user;
  owner = await make('Orlin');
  member = await make('Mila');
  stranger = await make('Stan');
  group = await services.groups.createGroup(owner, { title: 'Linear algebra', capacity: 4, topics: ['Algebra'] });
  await services.groups.joinGroup(member, group.id);
});
test.after(() => pool.end());

const sessions = () => count(pool, 'study_sessions');
const plan = (actor, input, id = group.id) =>
  services.studySessions.scheduleSession(actor, id, { durationMinutes: 90, location: 'Library, room 2', ...input });

test('AC-24 the owner plans a session; it is stored with the time read as Sofia time', async () => {
  const session = await plan(owner, { startsAt: inFuture(2 * DAY), note: '  Bring old exams  ' });
  assert.equal(await sessions(), 1);
  assert.equal(session.groupId, group.id);
  assert.equal(session.groupTitle, 'Linear algebra');
  assert.equal(session.durationMinutes, 90);
  assert.equal(session.location, 'Library, room 2');
  assert.equal(session.note, 'Bring old exams', 'spaces around the note are trimmed');
  assert.equal(session.endsAt.getTime() - session.startsAt.getTime(), 90 * 60 * 1000);
  assert.match(session.when, /^\w{3} \d{1,2} \w{3}, \d{2}:\d{2}–\d{2}:\d{2}$/);
});

test('AC-24 a wall-clock time is Sofia time: 18:00 in January is 16:00 UTC, in July 15:00 UTC', async () => {
  const fixed = createStudySessionsService({ pool, now: () => new Date('2026-12-01T00:00:00Z') });
  const winter = await fixed.scheduleSession(owner, group.id, { startsAt: '2027-01-15T18:00', durationMinutes: 60, location: 'Room 1' });
  assert.equal(winter.startsAt.toISOString(), '2027-01-15T16:00:00.000Z');
  assert.equal(winter.when, 'Fri 15 Jan, 18:00–19:00');
  const summer = await fixed.scheduleSession(owner, group.id, { startsAt: '2027-07-15T18:00', durationMinutes: 90, location: 'Room 1' });
  assert.equal(summer.startsAt.toISOString(), '2027-07-15T15:00:00.000Z');
  assert.equal(summer.when, 'Thu 15 Jul, 18:00–19:30');
});

test('AC-24 everyone signed in sees the upcoming sessions of a group, soonest first', async () => {
  await plan(owner, { startsAt: inFuture(3 * DAY), location: 'Later' });
  await plan(owner, { startsAt: inFuture(1 * DAY), location: 'Sooner' });
  for (const viewer of [owner, member, stranger]) {
    const list = await services.studySessions.listForGroup(viewer, group.id);
    assert.deepEqual(list.map((s) => s.location), ['Sooner', 'Later']);
  }
});

test('AC-24 "your next sessions" holds the sessions of every group you are in, and nothing else', async () => {
  const other = await services.groups.createGroup(stranger, { title: 'Physics', capacity: 3, topics: ['Physics'] });
  await plan(owner, { startsAt: inFuture(2 * DAY), location: 'Algebra room' });
  await plan(stranger, { startsAt: inFuture(1 * DAY), location: 'Physics lab' }, other.id);
  assert.deepEqual((await services.studySessions.listMine(member)).map((s) => s.location), ['Algebra room']);
  assert.deepEqual((await services.studySessions.listMine(owner)).map((s) => s.location), ['Algebra room']);
  assert.deepEqual((await services.studySessions.listMine(stranger)).map((s) => s.location), ['Physics lab']);
  await services.groups.joinGroup(stranger, group.id);
  assert.deepEqual((await services.studySessions.listMine(stranger)).map((s) => s.location), ['Physics lab', 'Algebra room']);
});

test('AC-25 only the owner plans or cancels sessions; others get 403 and nothing changes', async () => {
  for (const actor of [member, stranger]) {
    await assert.rejects(plan(actor, { startsAt: inFuture(DAY) }), (err) => err.code === 'forbidden' && err.message === 'Only the owner can plan sessions for this group');
  }
  assert.equal(await sessions(), 0);
  const session = await plan(owner, { startsAt: inFuture(DAY) });
  for (const actor of [member, stranger]) {
    await assert.rejects(services.studySessions.cancelSession(actor, session.id), { code: 'forbidden' });
  }
  assert.equal(await sessions(), 1);
});

test('AC-26 a wrong time, length or place is refused with a sentence that says what to fix', async () => {
  const cases = [
    [{ startsAt: '' }, 'Choose a date and a time for the session'],
    [{ startsAt: 'tomorrow' }, 'Choose a date and a time for the session'],
    [{ startsAt: '2027-02-30T18:00' }, 'Choose a date and a time that exist'],
    [{ startsAt: '2027-01-15T25:00' }, 'Choose a date and a time that exist'],
    [{ startsAt: '2027-01-15T18:75' }, 'Choose a date and a time that exist'],
    [{ startsAt: inFuture(-HOUR) }, 'Choose a time in the future'],
    [{ startsAt: inFuture(400 * DAY) }, 'Choose a time within the next year'],
    [{ startsAt: inFuture(DAY), durationMinutes: 10 }, 'Length must be a whole number of minutes from 15 to 480'],
    [{ startsAt: inFuture(DAY), durationMinutes: 481 }, 'Length must be a whole number of minutes from 15 to 480'],
    [{ startsAt: inFuture(DAY), durationMinutes: '1.5' }, 'Length must be a whole number of minutes from 15 to 480'],
    [{ startsAt: inFuture(DAY), location: '   ' }, 'Place must be 1 to 200 characters'],
    [{ startsAt: inFuture(DAY), location: 'x'.repeat(201) }, 'Place must be 1 to 200 characters'],
    [{ startsAt: inFuture(DAY), note: 'x'.repeat(301) }, 'Note must be 300 characters or fewer'],
  ];
  for (const [input, message] of cases) {
    await assert.rejects(plan(owner, input), (err) => err.code === 'invalid' && err.message === message, JSON.stringify(input).slice(0, 60));
  }
  await assert.rejects(services.studySessions.scheduleSession(owner, group.id, undefined), { code: 'invalid' });
  await assert.rejects(
    services.studySessions.scheduleSession(owner, group.id, { startsAt: inFuture(DAY), durationMinutes: 60 }),
    (err) => err.message === 'Place must be 1 to 200 characters',
    'a missing place'
  );
  assert.equal(await sessions(), 0);
});

test('AC-27 a session that has ended is no longer listed', async () => {
  await plan(owner, { startsAt: inFuture(DAY), location: 'Next week' });
  await pool.query(
    `INSERT INTO study_sessions (group_id, starts_at, duration_minutes, location)
     VALUES ($1, now() - interval '2 hours', 60, 'Ended'), ($1, now() - interval '30 minutes', 60, 'Running now')`,
    [group.id]
  );
  assert.deepEqual((await services.studySessions.listForGroup(member, group.id)).map((s) => s.location), ['Running now', 'Next week']);
  assert.deepEqual((await services.studySessions.listMine(member)).map((s) => s.location), ['Running now', 'Next week']);
});

test('AC-27 the owner cancels a session, and deleting the group removes its sessions', async () => {
  const first = await plan(owner, { startsAt: inFuture(DAY) });
  await plan(owner, { startsAt: inFuture(2 * DAY) });
  assert.equal(await services.studySessions.cancelSession(owner, first.id), group.id);
  assert.equal(await sessions(), 1);
  await services.groups.deleteGroup(owner, group.id);
  assert.equal(await sessions(), 0);
});

test('sessions need a signed-in user and a group or session that exists', async () => {
  const s = services.studySessions;
  for (const call of [() => plan(null, { startsAt: inFuture(DAY) }), () => s.listForGroup(null, group.id), () => s.listMine(null), () => s.cancelSession(null, 1)]) {
    await assert.rejects(call(), { code: 'unauthenticated' });
  }
  await assert.rejects(plan(owner, { startsAt: inFuture(DAY) }, 999999), (err) => err.code === 'not_found' && err.message === 'Group not found');
  await assert.rejects(plan(owner, { startsAt: inFuture(DAY) }, 'abc'), { code: 'not_found' });
  await assert.rejects(s.listForGroup(owner, 999999), (err) => err.message === 'Group not found');
  await assert.rejects(s.cancelSession(owner, 999999), (err) => err.code === 'not_found' && err.message === 'Session not found');
  await assert.rejects(s.cancelSession(owner, -1), (err) => err.message === 'Session not found');
});
