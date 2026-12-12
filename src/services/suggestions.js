'use strict';

const { AppError } = require('./errors');
const groups = require('../data/groups');
const topics = require('../data/topics');
const { withTransaction } = require('../data/db');
const { cleanTopics } = require('./topic-names');

const MAX_SUGGESTIONS = 5;
const MAX_REASON_LENGTH = 140;
const MAX_CANDIDATES = 50;
const DEFAULT_TIMEOUT_MS = 5000;

function requireActor(actor) {
  if (!actor) throw new AppError('unauthenticated', 'Sign in to continue');
}

// Rejects after `ms`, so a model that hangs cannot hold the page. The timer is always cleared.
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('the model did not answer in time')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// The model's words are shown to people, so they are cut to length (and escaped by the template).
function cleanReason(value) {
  return String(value ?? '').trim().slice(0, MAX_REASON_LENGTH);
}

// What the model said, checked against the database. An id that is not one of the groups we
// offered (made up, full, already joined, or not a whole number) is dropped, and so is a repeat.
function checkAnswer(parsed, offered) {
  const list = Array.isArray(parsed) ? parsed : parsed?.suggestions;
  if (!Array.isArray(list)) throw new Error('the answer has no list of suggestions');
  const seen = new Set();
  const checked = [];
  for (const item of list) {
    const group = offered.get(item?.groupId);
    if (group && !seen.has(group.id)) {
      seen.add(group.id);
      checked.push({ group, reason: cleanReason(item.reason) });
    }
    if (checked.length === MAX_SUGGESTIONS) break;
  }
  return checked;
}

// No model needed: groups that share topics with the user, the most shared first, newest first
// among equals (the candidates arrive newest first and the sort is stable).
function rankByTopics(candidates, interests) {
  const mine = new Set(interests.map((name) => name.toLowerCase()));
  return candidates
    .map((group) => ({ group, shared: group.topics.filter((name) => mine.has(name.toLowerCase())) }))
    .filter(({ shared }) => shared.length > 0)
    .sort((a, b) => b.shared.length - a.shared.length)
    .slice(0, MAX_SUGGESTIONS)
    .map(({ group, shared }) => ({ group, reason: `Shares your topics: ${shared.join(', ')}` }));
}

// `model` is the provider client (src/integrations/gemini.js, or a fake in tests); this service
// never imports it. With no client, or when it fails, the topic ranking is used instead.
function createSuggestionsService({ pool, model, timeoutMs }) {
  const limit = timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function getInterests(actor) {
    requireActor(actor);
    return topics.namesForUser(pool, actor.id);
  }

  async function setInterests(actor, input) {
    requireActor(actor);
    const names = cleanTopics(input);
    await withTransaction(pool, async (client) => {
      await topics.clearForUser(client, actor.id);
      for (const name of names) {
        await topics.linkUser(client, { userId: actor.id, topicId: await topics.upsert(client, name) });
      }
    });
    return topics.namesForUser(pool, actor.id);
  }

  // What the model said, as { status, suggestions }. status: 'ok' (usable suggestions),
  // 'no-match' (it answered that nothing fits), 'failed' (error, timeout or a bad answer),
  // or 'off' (no model configured).
  async function askModel(interests, candidates) {
    if (!model) return { status: 'off' };
    // Only these fields leave the app: topic names, and each group's id, title, topics and
    // free places. Never an email, a display name or a member list.
    const input = {
      topics: interests,
      groups: candidates.map((g) => ({ id: g.id, title: g.title, topics: g.topics, freePlaces: g.freePlaces })),
    };
    try {
      const parsed = JSON.parse(await withTimeout(model.suggest(input), limit));
      const checked = checkAnswer(parsed, new Map(candidates.map((g) => [g.id, g])));
      return checked.length ? { status: 'ok', suggestions: checked } : { status: 'no-match' };
    } catch (err) {
      console.warn(`Suggestions: the model failed (${err.message}); using topic matching`);
      return { status: 'failed' };
    }
  }

  // Always answers: from the model when it gives something usable, otherwise by shared topics.
  async function suggest(actor) {
    requireActor(actor);
    const interests = await topics.namesForUser(pool, actor.id);
    const candidates = await groups.listCandidates(pool, { userId: actor.id, limit: MAX_CANDIDATES });
    // `model` tells the page what happened, so it can say when the model failed.
    if (interests.length === 0 || candidates.length === 0) {
      return { source: 'topics', model: 'not-asked', suggestions: [], interests };
    }
    const answer = await askModel(interests, candidates);
    if (answer.status === 'ok') return { source: 'ai', model: 'ok', suggestions: answer.suggestions, interests };
    return { source: 'topics', model: answer.status, suggestions: rankByTopics(candidates, interests), interests };
  }

  return { getInterests, setInterests, suggest };
}

module.exports = { createSuggestionsService };
