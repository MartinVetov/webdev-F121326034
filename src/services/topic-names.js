'use strict';

const { AppError } = require('./errors');

const MAX_TOPICS = 8;
const MAX_TOPIC_LENGTH = 40;

// Trims, drops empties and repeats (ignoring case), and checks how many names there are and
// how long each one is. Shared by group tags and a user's topic interests.
function cleanTopics(input) {
  const seen = new Set();
  const names = [];
  for (const raw of Array.isArray(input) ? input : []) {
    const name = String(raw).trim();
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      names.push(name);
    }
  }
  if (names.length > MAX_TOPICS) throw new AppError('invalid', `Use at most ${MAX_TOPICS} topics`, { field: 'topics' });
  if (names.some((name) => name.length > MAX_TOPIC_LENGTH)) {
    throw new AppError('invalid', `Each topic must be ${MAX_TOPIC_LENGTH} characters or fewer`, { field: 'topics' });
  }
  return names;
}

module.exports = { cleanTopics };
