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
