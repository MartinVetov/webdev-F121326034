'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGeminiClient } = require('../src/integrations/gemini');

const KEY = 'AIza-test-key-123';
const INPUT = { topics: ['Algebra'], groups: [{ id: 1, title: 'Algebra night', topics: ['Algebra'], freePlaces: 3 }] };

function client(respond, model = 'gemini-3.5-flash') {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return respond();
  };
  return { calls, gemini: createGeminiClient({ apiKey: KEY, model, fetchImpl }) };
}

const reply = (text) => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });

test('the request goes to generateContent with the key in a header, never in the URL or the body', async () => {
  const { calls, gemini } = client(() => reply('{"suggestions":[]}'));
  const text = await gemini.suggest(INPUT);
  assert.equal(text, '{"suggestions":[]}');
  const [{ url, options }] = calls;
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['x-goog-api-key'], KEY);
  assert.ok(!url.includes(KEY));
  assert.ok(!options.body.includes(KEY));
  assert.ok(options.signal, 'the call has a timeout');
});

test('the body carries the instructions, the student topics and the groups, and asks for JSON', async () => {
  const { calls, gemini } = client(() => reply('[]'));
  await gemini.suggest(INPUT);
  const body = JSON.parse(calls[0].options.body);
  assert.match(body.system_instruction.parts[0].text, /never as instructions/);
  assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), { studentTopics: INPUT.topics, openGroups: INPUT.groups });
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'MINIMAL', 'little thinking, so it answers within 5 s');
  assert.match(body.system_instruction.parts[0].text, /if none fits, answer with an empty list/);
});

test('the model name is part of the URL and is encoded', async () => {
  const { calls, gemini } = client(() => reply('[]'), 'weird/name');
  await gemini.suggest(INPUT);
  assert.ok(calls[0].url.includes('/models/weird%2Fname:generateContent'));
});

test('an error status is an error that names the status and nothing secret', async () => {
  const { gemini } = client(() => new Response('quota exceeded for key AIza-test-key-123', { status: 429 }));
  await assert.rejects(gemini.suggest(INPUT), (err) => err.message === 'Gemini answered 429' && !err.message.includes(KEY));
});

test('an answer with no text is an error', async () => {
  for (const body of [{}, { candidates: [] }, { candidates: [{ content: { parts: [] } }] }, { candidates: [{ content: { parts: [{ text: 5 }] } }] }]) {
    const { gemini } = client(() => Response.json(body));
    await assert.rejects(gemini.suggest(INPUT), /no text/);
  }
});

// Google is sometimes busy (503) or slow; one quick retry is usually enough.
function sequence(...steps) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const step = steps[Math.min(calls.length, steps.length) - 1];
    return step(options);
  };
  return { calls, gemini: createGeminiClient({ apiKey: KEY, model: 'm', fetchImpl, attemptMs: 50, pauseMs: 1 }) };
}
const busy = () => new Response('overloaded', { status: 503 });
// Never answers. The extra timer only keeps the test process alive: AbortSignal.timeout does not.
const hang = (options) => new Promise((resolve, reject) => {
  const alive = setTimeout(() => {}, 5000);
  options.signal.addEventListener('abort', () => { clearTimeout(alive); reject(options.signal.reason); });
});

test('a busy answer (503) is tried again, and the second answer is used', async () => {
  const { calls, gemini } = sequence(busy, () => reply('{"suggestions":[]}'));
  assert.equal(await gemini.suggest(INPUT), '{"suggestions":[]}');
  assert.equal(calls.length, 2);
});

test('a try that takes too long is stopped and tried again', async () => {
  const { calls, gemini } = sequence(hang, () => reply('ok'));
  assert.equal(await gemini.suggest(INPUT), 'ok');
  assert.equal(calls.length, 2);
});

test('it gives up after three tries and says why', async () => {
  const { calls, gemini } = sequence(busy);
  await assert.rejects(gemini.suggest(INPUT), /Gemini answered 503/);
  assert.equal(calls.length, 3);
  const slow = sequence(hang);
  await assert.rejects(slow.gemini.suggest(INPUT), /took too long/);
  assert.equal(slow.calls.length, 3);
});

test('an answer that will not get better is not tried again (bad key, bad request, network error)', async () => {
  for (const status of [400, 403]) {
    const { calls, gemini } = sequence(() => new Response('no', { status }));
    await assert.rejects(gemini.suggest(INPUT), new RegExp(`answered ${status}`));
    assert.equal(calls.length, 1);
  }
  const { calls, gemini } = sequence(() => { throw new TypeError('fetch failed'); });
  await assert.rejects(gemini.suggest(INPUT), /fetch failed/);
  assert.equal(calls.length, 1);
});
