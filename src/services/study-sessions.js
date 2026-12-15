'use strict';

const { AppError } = require('./errors');
const groups = require('../data/groups');
const studySessions = require('../data/study-sessions');
const { withTransaction } = require('../data/db');

const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;
const MY_SESSIONS_LIMIT = 10;

function invalid(message, field = null) {
  return new AppError('invalid', message, { field });
}

function requireActor(actor) {
  if (!actor) throw new AppError('unauthenticated', 'Sign in to continue');
}

// An id that cannot exist is the same as one that does not.
function checkId(id, what) {
  if (!Number.isSafeInteger(id) || id < 1) throw new AppError('not_found', `${what} not found`);
  return id;
}

// 'YYYY-MM-DDTHH:MM' (what a datetime-local field sends) that is a real calendar date and time.
function parseLocalTime(value) {
  const match = LOCAL_TIME.exec(String(value ?? '').trim());
  if (!match) throw invalid('Choose a date and a time for the session', 'startsAt');
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  // An hour past 23 rolls over to the next day, so the date check catches it; a minute past 59 may not.
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || minute > 59) {
    throw invalid('Choose a date and a time that exist', 'startsAt');
  }
  return match[0];
}

function parseSessionInput(input) {
  const localTime = parseLocalTime(input.startsAt);
  const durationMinutes = Number(input.durationMinutes);
  if (!Number.isInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > 480) {
    throw invalid('Length must be a whole number of minutes from 15 to 480', 'durationMinutes');
  }
  const location = String(input.location ?? '').trim();
  if (location.length < 1 || location.length > 200) throw invalid('Place must be 1 to 200 characters', 'location');
  const note = String(input.note ?? '').trim();
  if (note.length > 300) throw invalid('Note must be 300 characters or fewer', 'note');
  return { localTime, durationMinutes, location, note };
}

// Study sessions: the owner of a group plans them; anyone signed in sees what is coming up.
//   timeZone  the zone in which times are typed and shown (default Europe/Sofia)
//   now       the clock, so tests can fix it
function createStudySessionsService({ pool, timeZone = 'Europe/Sofia', now = () => new Date() }) {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' });
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

  // Adds the end time and a readable "Tue 16 Dec, 18:00–19:30" in the app's time zone.
  function present(session) {
    const startsAt = new Date(session.startsAt);
    const endsAt = new Date(startsAt.getTime() + session.durationMinutes * 60 * 1000);
    return { ...session, startsAt, endsAt, when: `${day.format(startsAt)}, ${clock.format(startsAt)}–${clock.format(endsAt)}` };
  }

  // The owner check for sessions, with the group's row locked like every other change to it.
  async function lockOwnedGroup(client, actor, groupId) {
    const group = await groups.lockById(client, checkId(groupId, 'Group'));
    if (!group) throw new AppError('not_found', 'Group not found');
    if (group.ownerId !== actor.id) throw new AppError('forbidden', 'Only the owner can plan sessions for this group');
    return group;
  }

  async function scheduleSession(actor, groupId, input) {
    requireActor(actor);
    const fields = parseSessionInput(input ?? {});
    const id = await withTransaction(pool, async (client) => {
      const group = await lockOwnedGroup(client, actor, groupId);
      const startsAt = new Date(await studySessions.toInstant(client, { localTime: fields.localTime, timeZone }));
      const left = startsAt.getTime() - now().getTime();
      if (left <= 0) throw invalid('Choose a time in the future', 'startsAt');
      if (left > MAX_AHEAD_MS) throw invalid('Choose a time within the next year', 'startsAt');
      return studySessions.insert(client, { groupId: group.id, timeZone, ...fields });
    });
    return present(await studySessions.findById(pool, id));
  }

  // Sessions of a group that have not ended, soonest first.
  async function listForGroup(actor, groupId) {
    requireActor(actor);
    const group = await groups.findById(pool, checkId(groupId, 'Group'));
    if (!group) throw new AppError('not_found', 'Group not found');
    return (await studySessions.listUpcomingForGroup(pool, group.id)).map(present);
  }

  // The next sessions in every group the user is in, soonest first.
  async function listMine(actor) {
    requireActor(actor);
    return (await studySessions.listUpcomingForUser(pool, actor.id, MY_SESSIONS_LIMIT)).map(present);
  }

  async function cancelSession(actor, sessionId) {
    requireActor(actor);
    const session = await studySessions.findById(pool, checkId(sessionId, 'Session'));
    if (!session) throw new AppError('not_found', 'Session not found');
    await withTransaction(pool, async (client) => {
      await lockOwnedGroup(client, actor, session.groupId);
      await studySessions.remove(client, session.id);
    });
    return session.groupId;
  }

  return { timeZone, scheduleSession, listForGroup, listMine, cancelSession };
}

module.exports = { createStudySessionsService };
