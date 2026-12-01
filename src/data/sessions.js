'use strict';

const { toUser } = require('./users');

async function insert(db, { tokenHash, userId, expiresAt }) {
  await db.query('INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
    tokenHash,
    userId,
    expiresAt,
  ]);
}

// The user of a session that has not expired, or null.
async function findUserByTokenHash(db, tokenHash) {
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.display_name, u.password_hash, u.created_at
       FROM auth_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash]
  );
  return toUser(rows[0]);
}

async function remove(db, tokenHash) {
  await db.query('DELETE FROM auth_sessions WHERE token_hash = $1', [tokenHash]);
}

module.exports = { insert, findUserByTokenHash, remove };
