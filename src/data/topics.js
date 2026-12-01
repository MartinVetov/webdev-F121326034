'use strict';

// Finds the topic with this name (case-insensitively) or creates it. Returns its id.
async function upsert(db, name) {
  const { rows } = await db.query(
    `INSERT INTO topics (name) VALUES ($1)
     ON CONFLICT (lower(name)) DO UPDATE SET name = topics.name
     RETURNING id`,
    [name]
  );
  return Number(rows[0].id);
}

// The names of the topics a user wants to study, in alphabetical order.
async function namesForUser(db, userId) {
  const { rows } = await db.query(
    `SELECT t.name FROM user_topics ut JOIN topics t ON t.id = ut.topic_id
      WHERE ut.user_id = $1 ORDER BY lower(t.name)`,
    [userId]
  );
  return rows.map((row) => row.name);
}

async function clearForUser(db, userId) {
  await db.query('DELETE FROM user_topics WHERE user_id = $1', [userId]);
}

async function linkUser(db, { userId, topicId }) {
  await db.query('INSERT INTO user_topics (user_id, topic_id) VALUES ($1, $2)', [userId, topicId]);
}

module.exports = { upsert, namesForUser, clearForUser, linkUser };
