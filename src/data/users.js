'use strict';

// Only the data layer writes SQL. Every function takes `db`: a pool or a transaction client.
const COLUMNS = 'id, email, display_name, password_hash, created_at';

function toUser(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    createdAt: row.created_at,
  };
}

// Returns null when the email is already taken (case-insensitively), decided by the database.
async function insertUser(db, { email, displayName, passwordHash }) {
  const { rows } = await db.query(
    `INSERT INTO users (email, display_name, password_hash)
     VALUES ($1, $2, $3)
     ON CONFLICT (lower(email)) DO NOTHING
     RETURNING ${COLUMNS}`,
    [email, displayName, passwordHash]
  );
  return toUser(rows[0]);
}

async function findByEmail(db, email) {
  const { rows } = await db.query(`SELECT ${COLUMNS} FROM users WHERE lower(email) = lower($1)`, [email]);
  return toUser(rows[0]);
}

// Holds a lock on this email until the transaction ends, so two sign-ins with the same email
// are handled one after the other and cannot both create the account.
async function lockEmail(db, email) {
  await db.query('SELECT pg_advisory_xact_lock(hashtext(lower($1)))', [email]);
}

module.exports = { insertUser, findByEmail, lockEmail, toUser };
