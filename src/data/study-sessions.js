'use strict';

// SQL for study sessions. Times are stored as timestamptz; a wall-clock time from a form is
// read in the app's time zone (`AT TIME ZONE`), so 18:00 means 18:00 in Sofia, not on the server.

const SELECT_SESSIONS = `
  SELECT s.id, s.group_id, s.starts_at, s.duration_minutes, s.location, s.note, g.title AS group_title
    FROM study_sessions s JOIN groups g ON g.id = s.group_id`;

function toSession(row) {
  return {
    id: Number(row.id),
    groupId: Number(row.group_id),
    groupTitle: row.group_title,
    startsAt: row.starts_at,
    durationMinutes: row.duration_minutes,
    location: row.location,
    note: row.note,
  };
}

// `localTime` is 'YYYY-MM-DDTHH:MM' as typed; `timeZone` is an IANA name such as Europe/Sofia.
async function insert(db, { groupId, localTime, timeZone, durationMinutes, location, note }) {
  const { rows } = await db.query(
    `INSERT INTO study_sessions (group_id, starts_at, duration_minutes, location, note)
     VALUES ($1, ($2::timestamp AT TIME ZONE $3), $4, $5, $6)
     RETURNING id`,
    [groupId, localTime, timeZone, durationMinutes, location, note]
  );
  return Number(rows[0].id);
}

// The instant a wall-clock time stands for, without storing anything.
async function toInstant(db, { localTime, timeZone }) {
  const { rows } = await db.query('SELECT ($1::timestamp AT TIME ZONE $2) AS at', [localTime, timeZone]);
  return rows[0].at;
}

async function findById(db, id) {
  const { rows } = await db.query(`${SELECT_SESSIONS} WHERE s.id = $1`, [id]);
  return rows[0] ? toSession(rows[0]) : null;
}

// Sessions of one group that have not ended yet, soonest first.
async function listUpcomingForGroup(db, groupId) {
  const { rows } = await db.query(
    `${SELECT_SESSIONS}
      WHERE s.group_id = $1 AND s.starts_at + make_interval(mins => s.duration_minutes) > now()
      ORDER BY s.starts_at, s.id`,
    [groupId]
  );
  return rows.map(toSession);
}

// Sessions that have not ended yet in every group the user is in (as owner or member).
async function listUpcomingForUser(db, userId, limit) {
  const { rows } = await db.query(
    `${SELECT_SESSIONS}
       JOIN memberships m ON m.group_id = s.group_id AND m.user_id = $1
      WHERE s.starts_at + make_interval(mins => s.duration_minutes) > now()
      ORDER BY s.starts_at, s.id
      LIMIT $2`,
    [userId, limit]
  );
  return rows.map(toSession);
}

async function remove(db, id) {
  await db.query('DELETE FROM study_sessions WHERE id = $1', [id]);
}

module.exports = { insert, toInstant, findById, listUpcomingForGroup, listUpcomingForUser, remove };
