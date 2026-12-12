'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb, count } = require('./helpers');
const { createContainer } = require('../src/container');
const { tools, executeTool, useRuntime, closeRuntime } = require('../mcp-server/tools');

let pool;
let services;
let ana; // the person the MCP token belongs to
let anaToken;
let owner;
let group;

test.before(async () => {
  pool = await openDb();
  services = createContainer(pool).services;
});
test.beforeEach(async (t) => {
  t.mock.method(console, 'error', () => {}); // an unexpected failure is logged to stderr
  await resetDb(pool);
  const a = await services.auth.signUp({ email: 'ana@example.com', password: 'correct horse', displayName: 'Ana' });
  ana = a.user;
  anaToken = a.token;
  owner = (await services.auth.signUp({ email: 'owner@example.com', password: 'battery staple', displayName: 'Orlin' })).user;
  group = await services.groups.createGroup(owner, { title: 'Linear algebra', capacity: 3, topics: ['Algebra'] });
  useRuntime({ services, token: anaToken });
});
test.after(async () => {
  useRuntime(null);
  await pool.end();
});

const call = async (name, args) => {
  const result = await executeTool(name, args);
  return { ...result, text: result.content[0].text };
};
const members = (id = group.id) => count(pool, 'memberships', 'group_id = $1', [id]);

test('AC-19 the tool list has the four project tools and the two lecture tools, each with a real description', () => {
  assert.deepEqual(tools.map((t) => t.name).sort(), ['count_lectures', 'find_lecture', 'get_group', 'join_group', 'list_open_groups', 'upcoming_sessions']);
  for (const tool of tools) {
    assert.ok(tool.description.length >= 20, `${tool.name} needs a description of at least 20 characters`);
    assert.equal(tool.inputSchema.type, 'object');
  }
  for (const name of ['get_group', 'join_group']) {
    const tool = tools.find((t) => t.name === name);
    assert.equal(tool.inputSchema.properties.id.type, 'integer');
    assert.deepEqual(tool.inputSchema.required, ['id']);
    assert.ok(!('userId' in tool.inputSchema.properties), `${name} cannot be pointed at another user`);
  }
});

test('AC-19 the lecture tools from Exercise 1 still work', async () => {
  assert.equal((await call('count_lectures')).text, '10');
  assert.match((await call('find_lecture', { number: 5 })).text, /What the agent built, part 1/);
  assert.equal((await call('find_lecture', { number: 99 })).isError, true);
  assert.equal((await call('find_lecture', { number: 'x' })).isError, true);
});

test('AC-4 list_open_groups lists open groups, filters by topic, and leaves full groups out', async () => {
  await services.groups.createGroup(owner, { title: 'Physics lab', capacity: 3, topics: ['Physics'] });
  const tiny = await services.groups.createGroup(owner, { title: 'Tiny group', capacity: 2, topics: ['Algebra'] });
  await services.groups.joinGroup(ana, tiny.id);
  const all = JSON.parse((await call('list_open_groups', {})).text);
  assert.deepEqual(all.map((g) => g.title), ['Physics lab', 'Linear algebra']);
  assert.deepEqual(all[1], {
    id: group.id,
    title: 'Linear algebra',
    description: '',
    topics: ['Algebra'],
    owner: 'Orlin',
    capacity: 3,
    freePlaces: 2,
  });
  const algebra = JSON.parse((await call('list_open_groups', { topic: 'algebra' })).text);
  assert.deepEqual(algebra.map((g) => g.title), ['Linear algebra']);
  assert.equal(JSON.parse((await call('list_open_groups')).text).length, 2, 'arguments are optional');
});

test('AC-4 get_group shows the group, its members, and what the signed-in user is in it', async () => {
  const before = JSON.parse((await call('get_group', { id: group.id })).text);
  assert.equal(before.you, 'not in this group');
  assert.deepEqual(before.members, [{ name: 'Orlin', role: 'owner' }]);
  await services.groups.joinGroup(ana, group.id);
  const after = JSON.parse((await call('get_group', { id: group.id })).text);
  assert.equal(after.you, 'member');
  assert.equal(after.freePlaces, 1);
  assert.deepEqual(after.members.map((m) => m.name), ['Orlin', 'Ana']);
});

test('AC-6 join_group joins the signed-in user and takes one free place', async () => {
  const res = await call('join_group', { id: group.id });
  assert.equal(res.isError, false);
  const body = JSON.parse(res.text);
  assert.equal(body.message, 'You joined this group.');
  assert.equal(body.group.freePlaces, 1);
  assert.equal(await count(pool, 'memberships', 'group_id = $1 AND user_id = $2', [group.id, ana.id]), 1);
});

test('AC-20 join_group on a full group is a tool error with the same message as the web app, and adds no row', async () => {
  const dan = (await services.auth.signUp({ email: 'dan@example.com', password: 'correct horse', displayName: 'Dan' })).user;
  const cleo = (await services.auth.signUp({ email: 'cleo@example.com', password: 'correct horse', displayName: 'Cleo' })).user;
  await services.groups.joinGroup(dan, group.id);
  await services.groups.joinGroup(cleo, group.id);
  const fromService = await services.groups.joinGroup(ana, group.id).catch((err) => err.message);
  const res = await call('join_group', { id: group.id });
  assert.equal(res.isError, true);
  assert.equal(res.text, 'This group is full');
  assert.equal(res.text, fromService, 'the web app and the tool show the same sentence');
  assert.equal(await members(), 3);
});

test('AC-20 the same rules apply: joining twice, a missing group and a bad id are tool errors', async () => {
  await call('join_group', { id: group.id });
  assert.deepEqual([(await call('join_group', { id: group.id })).isError, (await call('join_group', { id: group.id })).text], [true, 'You are already in this group']);
  assert.equal((await call('join_group', { id: 999999 })).text, 'Group not found');
  assert.equal((await call('get_group', { id: 999999 })).text, 'Group not found');
  for (const args of [{}, { id: '5' }, { id: 1.5 }, { id: null }]) {
    const res = await call('join_group', args);
    assert.deepEqual([res.isError, res.text], [true, 'Group id must be an integer']);
    assert.equal((await call('get_group', args)).isError, true);
  }
  assert.equal(await members(), 2);
});

test('AC-20 an unknown tool name is not a tool result: the server answers it as a protocol error', async () => {
  assert.equal(await executeTool('no_such_tool', {}), null);
  assert.equal(await executeTool('toString', {}), null);
});

test('AC-21 join_group always joins the token\'s own user, whatever else the arguments say', async () => {
  const res = await call('join_group', { id: group.id, userId: owner.id, user: 'Orlin', email: 'owner@example.com' });
  assert.equal(res.isError, false);
  assert.equal(await count(pool, 'memberships', 'group_id = $1 AND user_id = $2 AND role = $3', [group.id, ana.id, 'member']), 1);
  assert.equal(await members(), 2, 'only the token\'s user was added');
});

test('AC-21 a missing, invalid or expired token is refused by every project tool and changes nothing', async () => {
  const expired = (await services.auth.signUp({ email: 'old@example.com', password: 'correct horse', displayName: 'Old' })).token;
  await pool.query(`UPDATE auth_sessions SET expires_at = now() - interval '1 minute' WHERE user_id = (SELECT id FROM users WHERE email = 'old@example.com')`);
  for (const token of [undefined, '', 'not-a-token', expired]) {
    useRuntime({ services, token });
    for (const [name, args] of [['list_open_groups', {}], ['get_group', { id: group.id }], ['join_group', { id: group.id }], ['upcoming_sessions', {}]]) {
      const res = await call(name, args);
      assert.equal(res.isError, true, `${name} with token ${JSON.stringify(token)}`);
      assert.match(res.text, /Not signed in: MCP_TOKEN is missing, invalid or expired/);
    }
  }
  assert.equal(await members(), 1);
});

test('AC-21 a token after the person signed out stops working', async () => {
  await services.auth.signOut(anaToken);
  assert.equal((await call('join_group', { id: group.id })).isError, true);
  assert.equal(await members(), 1);
});

test('AC-28 upcoming_sessions lists the sessions of the groups the token\'s user is in, soonest first, in Sofia time', async () => {
  const fixedNow = new Date();
  const later = (days) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(fixedNow.getTime() + days * 864e5)).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  };
  assert.deepEqual(JSON.parse((await call('upcoming_sessions', {})).text), [], 'nothing yet');
  const other = await services.groups.createGroup(owner, { title: 'Physics lab', capacity: 3, topics: ['Physics'] });
  await services.studySessions.scheduleSession(owner, group.id, { startsAt: later(3), durationMinutes: 90, location: 'Room 2', note: 'Old exams' });
  await services.studySessions.scheduleSession(owner, other.id, { startsAt: later(1), durationMinutes: 60, location: 'Lab' });
  await services.groups.joinGroup(ana, group.id);
  const res = await call('upcoming_sessions');
  assert.equal(res.isError, false);
  const list = JSON.parse(res.text);
  assert.deepEqual(list.map((s) => [s.group, s.place, s.minutes, s.note]), [['Linear algebra', 'Room 2', 90, 'Old exams']], 'only groups Ana is in');
  assert.match(list[0].when, /^\w{3} \d{1,2} \w{3}, \d{2}:\d{2}–\d{2}:\d{2}$/);
  assert.match(list[0].startsAt, /Z$/);
  await services.groups.joinGroup(ana, other.id);
  assert.deepEqual(JSON.parse((await call('upcoming_sessions')).text).map((s) => s.group), ['Physics lab', 'Linear algebra'], 'soonest first');
});

test('an unexpected failure is a generic tool error and is logged to stderr, not shown', async () => {
  useRuntime({
    token: anaToken,
    services: { auth: { authenticate: async () => ({ id: 1 }) }, groups: { listOpenGroups: async () => { throw new Error('connection refused at db.internal:5432'); } } },
  });
  const res = await call('list_open_groups', {});
  assert.deepEqual([res.isError, res.text], [true, 'Something went wrong. Please try again.']);
  assert.match(console.error.mock.calls[0].arguments[0].message, /db\.internal/);
});

test('the server builds its own services from DATABASE_URL and MCP_TOKEN on the first project tool call, and can be closed', async () => {
  const saved = { url: process.env.DATABASE_URL, token: process.env.MCP_TOKEN };
  try {
    useRuntime(null);
    delete process.env.DATABASE_URL;
    const notConfigured = await call('list_open_groups', {});
    assert.deepEqual([notConfigured.isError, notConfigured.text], [true, 'The MCP server is not configured: DATABASE_URL is missing']);

    process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
    process.env.MCP_TOKEN = anaToken;
    const res = await call('list_open_groups', {});
    assert.equal(res.isError, false);
    assert.equal(JSON.parse(res.text).length, 1);
    await closeRuntime();
    await closeRuntime(); // closing twice, or with nothing open, is harmless
  } finally {
    for (const [key, value] of [['DATABASE_URL', saved.url], ['MCP_TOKEN', saved.token]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    useRuntime({ services, token: anaToken });
  }
});
