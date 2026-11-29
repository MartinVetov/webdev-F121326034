'use strict';

const { toUser } = require('./users');

// The user a provider account is linked to, or null.
async function findUser(db, { provider, subject }) {
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.display_name, u.password_hash, u.created_at
       FROM identities i JOIN users u ON u.id = i.user_id
      WHERE i.provider = $1 AND i.subject = $2`,
    [provider, subject]
  );
  return toUser(rows[0]);
}

async function insert(db, { userId, provider, subject }) {
  await db.query('INSERT INTO identities (user_id, provider, subject) VALUES ($1, $2, $3)', [userId, provider, subject]);
}

// The user's link to a provider, or null.
async function findForUser(db, { userId, provider }) {
  const { rows } = await db.query('SELECT subject FROM identities WHERE user_id = $1 AND provider = $2', [userId, provider]);
  return rows[0] ?? null;
}

// Holds the user's row until the transaction ends, so two connects for one user run one after the other.
async function lockUser(db, userId) {
  await db.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
}

module.exports = { findUser, insert, findForUser, lockUser };
