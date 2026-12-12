'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { openDb, resetDb, count } = require('./helpers');
const { createContainer } = require('../src/container');

// These tests start the real server (`node mcp-server/server.js`) and talk to it over stdio,
// the way an MCP client does.
const SERVER = path.join(__dirname, '..', 'mcp-server', 'server.js');
const ISSUE_TOKEN = path.join(__dirname, '..', 'mcp-server', 'issue-token.js');

let pool;
let services;
let ana;
let anaToken;
let group;

test.before(async () => {
  pool = await openDb();
  services = createContainer(pool).services;
});
test.beforeEach(async () => {
  await resetDb(pool);
  const a = await services.auth.signUp({ email: 'ana@example.com', password: 'correct horse', displayName: 'Ana' });
  ana = a.user;
  anaToken = a.token;
  const owner = (await services.auth.signUp({ email: 'owner@example.com', password: 'battery staple', displayName: 'Orlin' })).user;
  group = await services.groups.createGroup(owner, { title: 'Linear algebra', capacity: 2, topics: ['Algebra'] });
});
test.after(() => pool.end());

const rpc = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });

// Sends every line at once, closes stdin, and returns what the server printed and how it ended.
function run(lines, env = {}, file = SERVER, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], {
      env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL_TEST, MCP_TOKEN: anaToken, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`the server did not exit after its input closed. stdout so far: ${stdout}`));
    }, 15000);
    child.on('close', (code) => {
      clearTimeout(timer);
      const out = stdout.split('\n').filter(Boolean);
      resolve({ code, stderr, lines: out, get replies() { return out.map((l) => JSON.parse(l)); } });
    });
    child.stdin.end(lines.join('\n') + '\n');
  });
}

const textOf = (reply) => reply.result.content[0].text;

test('AC-19 over stdio the server lists the four project tools and the two lecture tools with real descriptions', async () => {
  const { replies, code } = await run([rpc(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } }), rpc(2, 'tools/list')]);
  assert.equal(code, 0);
  assert.equal(replies[0].result.capabilities.tools !== undefined, true);
  const list = replies[1].result.tools;
  assert.deepEqual(list.map((t) => t.name).sort(), ['count_lectures', 'find_lecture', 'get_group', 'join_group', 'list_open_groups', 'upcoming_sessions']);
  assert.ok(list.every((t) => t.description.length >= 20));
});

test('AC-20 over stdio, join_group on a full group is a tool error and an unknown tool is a protocol error', async () => {
  const dan = (await services.auth.signUp({ email: 'dan@example.com', password: 'correct horse', displayName: 'Dan' })).user;
  await services.groups.joinGroup(dan, group.id); // capacity 2: the owner and Dan fill it
  const { replies } = await run([
    rpc(1, 'tools/call', { name: 'join_group', arguments: { id: group.id } }),
    rpc(2, 'tools/call', { name: 'no_such_tool', arguments: {} }),
  ]);
  assert.equal(replies[0].result.isError, true);
  assert.equal(textOf(replies[0]), 'This group is full');
  assert.equal(replies[1].error.code, -32602);
  assert.equal(await count(pool, 'memberships', 'group_id = $1', [group.id]), 2);
});

test('AC-6 over stdio, join_group joins the token\'s user and answers in order with the other pipelined requests', async () => {
  const { replies, lines } = await run([
    rpc(1, 'tools/call', { name: 'list_open_groups', arguments: {} }),
    rpc(2, 'tools/call', { name: 'join_group', arguments: { id: group.id } }),
    rpc(3, 'tools/call', { name: 'get_group', arguments: { id: group.id } }),
    rpc(4, 'tools/call', { name: 'count_lectures', arguments: {} }),
  ]);
  assert.deepEqual(replies.map((r) => r.id), [1, 2, 3, 4], 'answers come back in the order asked');
  assert.equal(JSON.parse(textOf(replies[0])).length, 1);
  assert.equal(JSON.parse(textOf(replies[1])).message, 'You joined this group.');
  const seen = JSON.parse(textOf(replies[2]));
  assert.equal(seen.you, 'member');
  assert.equal(seen.freePlaces, 0);
  assert.equal(textOf(replies[3]), '10');
  assert.ok(lines.every((l) => l.startsWith('{"jsonrpc":"2.0"')), 'only protocol on stdout');
  assert.equal(await count(pool, 'memberships', 'group_id = $1 AND user_id = $2', [group.id, ana.id]), 1);
});

test('AC-21 over stdio, a missing or invalid MCP_TOKEN is refused and nothing changes', async () => {
  for (const MCP_TOKEN of ['', 'not-a-token']) {
    const { replies } = await run([rpc(1, 'tools/call', { name: 'join_group', arguments: { id: group.id } })], { MCP_TOKEN });
    assert.equal(replies[0].result.isError, true);
    assert.match(textOf(replies[0]), /Not signed in/);
  }
  assert.equal(await count(pool, 'memberships', 'group_id = $1', [group.id]), 1);
});

test('the server starts and answers lecture questions with no database configured, and exits when its input closes', async () => {
  const { replies, code } = await run([rpc(1, 'tools/call', { name: 'count_lectures', arguments: {} }), rpc(2, 'tools/call', { name: 'list_open_groups', arguments: {} })], { DATABASE_URL: '' });
  assert.equal(code, 0);
  assert.equal(textOf(replies[0]), '10');
  assert.match(textOf(replies[1]), /DATABASE_URL is missing/);
});

test('a line that is not JSON is a protocol error and the server keeps going', async () => {
  const { replies, stderr } = await run(['{not json', rpc(1, 'tools/call', { name: 'count_lectures', arguments: {} })]);
  assert.equal(replies[0].error.code, -32700);
  assert.equal(textOf(replies[1]), '10');
  assert.match(stderr, /SyntaxError/);
});

test('issue-token signs in with a password read from stdin and prints a token that works as MCP_TOKEN', async () => {
  const { lines, code, stderr } = await run(['correct horse'], {}, ISSUE_TOKEN, ['ana@example.com']);
  assert.equal(code, 0);
  assert.equal(lines.length, 1);
  assert.equal((await services.auth.authenticate(lines[0])).id, ana.id);
  assert.ok(!stderr.includes('correct horse'));
  assert.ok(!stderr.includes(lines[0]), 'the token is printed once, on stdout only');
});

test('issue-token refuses a wrong password, a missing email and a closed input, and prints no token', async () => {
  const wrong = await run(['wrong password'], {}, ISSUE_TOKEN, ['ana@example.com']);
  assert.equal(wrong.code, 1);
  assert.equal(wrong.lines.length, 0);
  assert.match(wrong.stderr, /Wrong email or password/);
  const noEmail = await run([], {}, ISSUE_TOKEN, []);
  assert.equal(noEmail.code, 1);
  assert.match(noEmail.stderr, /Usage: npm run mcp:token/);
  const closed = await run([''], {}, ISSUE_TOKEN, ['ana@example.com']);
  assert.equal(closed.code, 1);
  assert.equal(closed.lines.length, 0);
});
