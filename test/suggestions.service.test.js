'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, resetDb } = require('./helpers');
const { createAuthService } = require('../src/services/auth');
const { createGroupsService } = require('../src/services/groups');
const { createSuggestionsService } = require('../src/services/suggestions');

let pool;
let auth;
let groups;
let me; // the student who asks for suggestions
let owner; // owns the groups on offer

test.before(async () => {
  pool = await openDb();
  auth = createAuthService({ pool });
  groups = createGroupsService({ pool });
});
test.beforeEach(async (t) => {
  t.mock.method(console, 'warn', () => {}); // the service reports a failed model call; keep test output clean
  await resetDb(pool);
  me = (await auth.signUp({ email: 'me@example.com', password: 'correct horse', displayName: 'Maya Student' })).user;
  owner = (await auth.signUp({ email: 'owner-secret@example.com', password: 'battery staple', displayName: 'Orlin Ownerson' })).user;
});
test.after(() => pool.end());

// A fake model: records what it was sent and answers by calling `answer(input)`.
function fakeModel(answer) {
  const calls = [];
  return {
    calls,
    async suggest(input) {
      calls.push(input);
      return answer(input);
    },
  };
}

const answerWith = (list) => () => JSON.stringify({ suggestions: list });

async function makeGroup(title, topicsList, capacity = 5) {
  return groups.createGroup(owner, { title, capacity, topics: topicsList });
}

function service(model, timeoutMs) {
  return createSuggestionsService({ pool, model, timeoutMs });
}

async function withInterests(svc, names) {
  await svc.setInterests(me, names);
}

test('AC-15 when the model returns valid ids they are shown in the model order, with reasons, labelled as AI', async () => {
  const a = await makeGroup('Algebra night', ['Algebra']);
  const b = await makeGroup('Physics lab', ['Physics']);
  const model = fakeModel(answerWith([{ groupId: b.id, reason: 'You like physics' }, { groupId: a.id, reason: 'Good for algebra' }]));
  const svc = service(model);
  await withInterests(svc, ['Algebra', 'Physics']);
  const result = await svc.suggest(me);
  assert.equal(result.source, 'ai');
  assert.deepEqual(result.suggestions.map((s) => [s.group.title, s.reason]), [['Physics lab', 'You like physics'], ['Algebra night', 'Good for algebra']]);
  assert.equal(model.calls.length, 1);
});

test('AC-15 a bare array answer works too, and a long reason is cut to 140 characters', async () => {
  const a = await makeGroup('Algebra night', ['Algebra']);
  const svc = service(fakeModel(() => JSON.stringify([{ groupId: a.id, reason: `  ${'x'.repeat(300)}  ` }, { groupId: a.id, reason: 'again' }])));
  await withInterests(svc, ['Algebra']);
  const { source, suggestions } = await svc.suggest(me);
  assert.equal(source, 'ai');
  assert.equal(suggestions.length, 1, 'a repeated id is shown once');
  assert.equal(suggestions[0].reason.length, 140);
});

test('AC-15 a missing reason is allowed and shown as empty', async () => {
  const a = await makeGroup('Algebra night', ['Algebra']);
  const svc = service(fakeModel(answerWith([{ groupId: a.id }])));
  await withInterests(svc, ['Algebra']);
  assert.equal((await svc.suggest(me)).suggestions[0].reason, '');
});

test('AC-15 at most five suggestions are shown', async () => {
  const made = [];
  for (let i = 1; i <= 7; i++) made.push(await makeGroup(`Group ${i}`, ['Algebra']));
  const svc = service(fakeModel(answerWith(made.map((g) => ({ groupId: g.id, reason: 'fits' })))));
  await withInterests(svc, ['Algebra']);
  assert.equal((await svc.suggest(me)).suggestions.length, 5);
});

test('AC-16 ids that do not exist, are full, are already joined, repeat, or are not whole numbers are never shown', async () => {
  const good = await makeGroup('Open algebra', ['Algebra']);
  const full = await makeGroup('Full algebra', ['Algebra'], 2);
  await groups.joinGroup(await auth.signUp({ email: 'x@example.com', password: 'correct horse', displayName: 'X' }).then((r) => r.user), full.id);
  const mine = await groups.createGroup(me, { title: 'My own group', capacity: 4, topics: ['Algebra'] });
  const joined = await makeGroup('Joined algebra', ['Algebra']);
  await groups.joinGroup(me, joined.id);
  const svc = service(
    fakeModel(
      answerWith([
        { groupId: 999999, reason: 'made up' },
        { groupId: full.id, reason: 'full' },
        { groupId: mine.id, reason: 'mine' },
        { groupId: joined.id, reason: 'already in' },
        { groupId: String(good.id), reason: 'a string id' },
        { groupId: good.id + 0.5, reason: 'not whole' },
        null,
        'text',
        { reason: 'no id' },
        { groupId: good.id, reason: 'the only real one' },
      ])
    )
  );
  await withInterests(svc, ['Algebra']);
  const { source, suggestions } = await svc.suggest(me);
  assert.equal(source, 'ai');
  assert.deepEqual(suggestions.map((s) => s.group.id), [good.id]);
});

test('AC-16 when no id in the answer is usable, the topic ranking is shown instead, without an error', async () => {
  await makeGroup('Algebra night', ['Algebra']);
  const svc = service(fakeModel(answerWith([{ groupId: 424242, reason: 'nope' }])));
  await withInterests(svc, ['Algebra']);
  const { source, suggestions } = await svc.suggest(me);
  assert.equal(source, 'topics');
  assert.deepEqual(suggestions.map((s) => s.group.title), ['Algebra night']);
});

test('AC-17 a model that fails, times out, answers badly or is missing gives the topic ranking', async (t) => {
  await makeGroup('Algebra night', ['Algebra']);
  const failures = {
    'rate limit (429)': () => Promise.reject(new Error('Gemini answered 429')),
    'invalid JSON': () => 'this is not json',
    'JSON that is not a list': () => '{"unexpected": true}',
    'JSON null': () => 'null',
    'a JSON string': () => '"hello"',
  };
  for (const [name, answer] of Object.entries(failures)) {
    const svc = service(fakeModel(answer));
    await withInterests(svc, ['Algebra']);
    const result = await svc.suggest(me);
    assert.equal(result.source, 'topics', name);
    assert.equal(result.model, 'failed', name);
    assert.equal(result.suggestions.length, 1, name);
  }
  const noModel = service(null);
  assert.equal((await noModel.suggest(me)).source, 'topics', 'no model configured');
  assert.equal((await noModel.suggest(me)).model, 'off', 'no model configured');
  assert.ok(console.warn.mock.callCount() >= Object.keys(failures).length, 'failures are reported to the log');
  assert.match(console.warn.mock.calls[0].arguments[0], /using topic matching/);
});

test('AC-17 a model that never answers is given up on after the time limit', async () => {
  await makeGroup('Algebra night', ['Algebra']);
  const svc = service(fakeModel(() => new Promise(() => {})), 40);
  await withInterests(svc, ['Algebra']);
  const started = Date.now();
  const result = await svc.suggest(me);
  assert.equal(result.source, 'topics');
  assert.equal(result.model, 'failed', 'a timeout counts as a failure');
  assert.equal(result.suggestions.length, 1);
  assert.ok(Date.now() - started < 2000, 'the wait is bounded');
});

test('AC-17 the topic ranking puts the most shared topics first, then the newest, and skips unrelated groups', async () => {
  await makeGroup('Old algebra', ['Algebra']);
  await makeGroup('Algebra and physics', ['algebra', 'PHYSICS']);
  await makeGroup('New algebra', ['Algebra']);
  await makeGroup('Cooking', ['Food']);
  await makeGroup('No topics', []);
  const svc = service(null);
  await withInterests(svc, ['Algebra', 'Physics']);
  const { suggestions } = await svc.suggest(me);
  assert.deepEqual(suggestions.map((s) => s.group.title), ['Algebra and physics', 'New algebra', 'Old algebra']);
  // A topic keeps the spelling it was first saved with ("Algebra", from "Old algebra").
  assert.equal(suggestions[0].reason, 'Shares your topics: Algebra, PHYSICS');
});

test('AC-17 the topic ranking shows at most five groups', async () => {
  for (let i = 1; i <= 7; i++) await makeGroup(`Group ${i}`, ['Algebra']);
  const svc = service(null);
  await withInterests(svc, ['Algebra']);
  assert.equal((await svc.suggest(me)).suggestions.length, 5);
});

test('AC-18 only topic names and each group\'s id, title, topics and free places are sent to the model', async () => {
  const a = await makeGroup('Algebra night', ['Algebra'], 4);
  const model = fakeModel(answerWith([{ groupId: a.id, reason: 'ok' }]));
  const svc = service(model);
  await withInterests(svc, ['Algebra']);
  await svc.suggest(me);
  const [input] = model.calls;
  assert.deepEqual(Object.keys(input).sort(), ['groups', 'topics']);
  assert.deepEqual(input.topics, ['Algebra']);
  assert.deepEqual(input.groups, [{ id: a.id, title: 'Algebra night', topics: ['Algebra'], freePlaces: 3 }]);
  const sent = JSON.stringify(input);
  for (const secret of ['me@example.com', 'owner-secret@example.com', 'Maya', 'Orlin', 'Ownerson']) {
    assert.ok(!sent.includes(secret), `${secret} must not be sent`);
  }
});

test('AC-18 groups the user already belongs to or that are full are not offered to the model', async () => {
  await makeGroup('Open one', ['Algebra']);
  const joined = await makeGroup('Joined one', ['Algebra']);
  await groups.joinGroup(me, joined.id);
  await groups.createGroup(me, { title: 'Mine', capacity: 3, topics: ['Algebra'] });
  const model = fakeModel(answerWith([]));
  const svc = service(model);
  await withInterests(svc, ['Algebra']);
  await svc.suggest(me);
  assert.deepEqual(model.calls[0].groups.map((g) => g.title), ['Open one']);
});

test('without topics, or without anything to offer, the model is not called at all', async () => {
  const model = fakeModel(answerWith([]));
  const svc = service(model);
  await makeGroup('Algebra night', ['Algebra']);
  assert.deepEqual(await svc.suggest(me), { source: 'topics', model: 'not-asked', suggestions: [], interests: [] });
  await withInterests(svc, ['Chemistry']);
  const none = service(model);
  await resetGroups();
  assert.deepEqual((await none.suggest(me)).suggestions, []);
  assert.equal(model.calls.length, 0);
});

async function resetGroups() {
  await pool.query('DELETE FROM groups');
}

test('topic interests are saved, replaced, shown in alphabetical order and keep the first spelling', async () => {
  const svc = service(null);
  await makeGroup('Seed', ['Algebra']);
  assert.deepEqual(await svc.getInterests(me), []);
  assert.deepEqual(await svc.setInterests(me, ['physics', ' Algebra ', 'ALGEBRA', '']), ['Algebra', 'physics']);
  assert.deepEqual(await svc.setInterests(me, ['Chemistry']), ['Chemistry']);
  assert.deepEqual(await svc.setInterests(me, []), []);
});

test('topic interests refuse too many or too long names and change nothing', async () => {
  const svc = service(null);
  await svc.setInterests(me, ['Keep me']);
  await assert.rejects(svc.setInterests(me, Array.from({ length: 9 }, (_, i) => `t${i}`)), { code: 'invalid', message: 'Use at most 8 topics' });
  await assert.rejects(svc.setInterests(me, ['x'.repeat(41)]), { code: 'invalid' });
  assert.deepEqual(await svc.getInterests(me), ['Keep me']);
});

test('AC-3 interests and suggestions need a signed-in user', async () => {
  const svc = service(null);
  await assert.rejects(svc.getInterests(null), { code: 'unauthenticated' });
  await assert.rejects(svc.setInterests(null, ['a']), { code: 'unauthenticated' });
  await assert.rejects(svc.suggest(null), { code: 'unauthenticated' });
});

test('AC-17 the result says whether the model answered, said nothing fits, or was not asked', async () => {
  const a = await makeGroup('Algebra night', ['Algebra']);
  const ok = service(fakeModel(answerWith([{ groupId: a.id, reason: 'fits' }])));
  await withInterests(ok, ['Algebra']);
  assert.equal((await ok.suggest(me)).model, 'ok');
  const empty = await service(fakeModel(answerWith([]))).suggest(me);
  assert.deepEqual([empty.source, empty.model, empty.suggestions.length], ['topics', 'no-match', 1], 'an empty answer is not a failure');
});
