'use strict';

const FREE_PLACES = `g.capacity > (SELECT count(*) FROM memberships m WHERE m.group_id = g.id)`;

const SELECT_GROUPS = `
  SELECT g.id, g.owner_id, g.title, g.description, g.capacity, g.created_at,
         u.display_name AS owner_name,
         (SELECT count(*) FROM memberships m WHERE m.group_id = g.id)::int AS member_count,
         COALESCE((SELECT array_agg(t.name ORDER BY lower(t.name))
                     FROM group_topics gt JOIN topics t ON t.id = gt.topic_id
                    WHERE gt.group_id = g.id), '{}') AS topics
    FROM groups g JOIN users u ON u.id = g.owner_id`;

function toGroup(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    ownerId: Number(row.owner_id),
    ownerName: row.owner_name,
    title: row.title,
    description: row.description,
    capacity: row.capacity,
    memberCount: row.member_count,
    freePlaces: row.capacity - row.member_count,
    topics: row.topics,
    createdAt: row.created_at,
  };
}

// Groups that still have a free place, newest first, optionally only those tagged `topic`.
async function listOpen(db, { topic }) {
  const { rows } = await db.query(
    `${SELECT_GROUPS}
      WHERE ${FREE_PLACES}
        AND ($1::text IS NULL OR EXISTS (
              SELECT 1 FROM group_topics gt JOIN topics t ON t.id = gt.topic_id
               WHERE gt.group_id = g.id AND lower(t.name) = lower($1)))
      ORDER BY g.created_at DESC, g.id DESC`,
    [topic]
  );
  return rows.map(toGroup);
}

// Open groups the user is not in yet, newest first: the pool suggestions are chosen from.
async function listCandidates(db, { userId, limit }) {
  const { rows } = await db.query(
    `${SELECT_GROUPS}
      WHERE ${FREE_PLACES}
        AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.group_id = g.id AND m.user_id = $1)
      ORDER BY g.created_at DESC, g.id DESC
      LIMIT $2`,
    [userId, limit]
  );
  return rows.map(toGroup);
}

async function findById(db, id) {
  const { rows } = await db.query(`${SELECT_GROUPS} WHERE g.id = $1`, [id]);
  return toGroup(rows[0]);
}

async function insert(db, { ownerId, title, description, capacity }) {
  const { rows } = await db.query(
    'INSERT INTO groups (owner_id, title, description, capacity) VALUES ($1, $2, $3, $4) RETURNING id',
    [ownerId, title, description, capacity]
  );
  return Number(rows[0].id);
}

async function addMember(db, { groupId, userId, role }) {
  await db.query('INSERT INTO memberships (group_id, user_id, role) VALUES ($1, $2, $3)', [groupId, userId, role]);
}

async function linkTopic(db, { groupId, topicId }) {
  await db.query('INSERT INTO group_topics (group_id, topic_id) VALUES ($1, $2)', [groupId, topicId]);
}

// Reads the group row and locks it until the transaction ends, so two people joining the last
// free place are handled one after the other. Returns null when there is no such group.
async function lockById(db, id) {
  const { rows } = await db.query('SELECT id, owner_id, capacity FROM groups WHERE id = $1 FOR UPDATE', [id]);
  if (!rows[0]) return null;
  return { id: Number(rows[0].id), ownerId: Number(rows[0].owner_id), capacity: rows[0].capacity };
}

async function countMembers(db, groupId) {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM memberships WHERE group_id = $1', [groupId]);
  return rows[0].n;
}

async function findMembership(db, { groupId, userId }) {
  const { rows } = await db.query('SELECT role FROM memberships WHERE group_id = $1 AND user_id = $2', [groupId, userId]);
  return rows[0] ? { role: rows[0].role } : null;
}

async function removeMember(db, { groupId, userId }) {
  await db.query('DELETE FROM memberships WHERE group_id = $1 AND user_id = $2', [groupId, userId]);
}

async function listMembers(db, groupId) {
  const { rows } = await db.query(
    `SELECT u.id, u.display_name, m.role
       FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.group_id = $1
      ORDER BY (m.role = 'owner') DESC, m.joined_at, u.id`,
    [groupId]
  );
  return rows.map((r) => ({ userId: Number(r.id), displayName: r.display_name, role: r.role }));
}

async function update(db, { id, title, description, capacity }) {
  await db.query('UPDATE groups SET title = $2, description = $3, capacity = $4 WHERE id = $1', [
    id,
    title,
    description,
    capacity,
  ]);
}

async function clearTopics(db, groupId) {
  await db.query('DELETE FROM group_topics WHERE group_id = $1', [groupId]);
}

// Memberships and topic links go with the group (ON DELETE CASCADE in migration 001).
async function remove(db, id) {
  await db.query('DELETE FROM groups WHERE id = $1', [id]);
}

module.exports = {
  listOpen,
  listCandidates,
  findById,
  insert,
  addMember,
  linkTopic,
  lockById,
  countMembers,
  findMembership,
  removeMember,
  listMembers,
  update,
  clearTopics,
  remove,
};
