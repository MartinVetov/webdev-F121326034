'use strict';

const express = require('express');
const { AppError } = require('../services/errors');
const { NOTICES, statusFor, requireSignedInPage } = require('../http');

function splitTopics(value) {
  return String(value ?? '').split(',');
}

// Route handlers read the request and turn a result into a response. Every rule (who may do
// what, when a group is full) lives in the groups service.
function groupsRoutes({ groups, studySessions }) {
  const router = express.Router();
  const idOf = (req) => Number(req.params.id);

  async function showGroup(req, res, { status = 200, error = null, notice = null, sessionError = null, sessionField = null, sessionValues = {} } = {}) {
    const group = await groups.getGroup(req.user, idOf(req));
    const sessions = await studySessions.listForGroup(req.user, group.id);
    res.status(status).render('group', {
      title: group.title, group, error, notice, sessions, sessionError, sessionField, sessionValues, timeZone: studySessions.timeZone,
    });
  }

  // A conflict ("This group is full") is shown on the group's own page; any other error
  // goes to the shared error handler.
  const groupAction = (action, redirectTo) => async (req, res) => {
    try {
      await action(req.user, idOf(req));
    } catch (err) {
      if (!(err instanceof AppError) || err.code !== 'conflict') throw err;
      return showGroup(req, res, { status: statusFor(err), error: err.message });
    }
    return res.redirect(redirectTo(idOf(req)));
  };

  const editValues = (group) => ({ ...group, topics: group.topics.join(', ') });

  router.get('/', (req, res) => res.redirect('/groups'));

  router.get('/groups', requireSignedInPage, async (req, res) => {
    const topic = typeof req.query.topic === 'string' ? req.query.topic : '';
    const list = await groups.listOpenGroups(req.user, { topic });
    const mySessions = await studySessions.listMine(req.user);
    res.render('groups', { title: 'Study groups', groups: list, topic, mySessions, notice: NOTICES[req.query.notice] ?? null });
  });

  router.get('/groups/new', requireSignedInPage, (req, res) => {
    res.render('group-new', { title: 'New study group', error: null, values: {}, notice: null });
  });

  router.post('/groups', async (req, res) => {
    const body = req.body ?? {};
    try {
      await groups.createGroup(req.user, { ...body, topics: splitTopics(body.topics) });
      return res.redirect('/groups?notice=created');
    } catch (err) {
      if (!(err instanceof AppError) || err.code === 'unauthenticated') throw err;
      return res
        .status(statusFor(err))
        .render('group-new', { title: 'New study group', error: err.message, errorField: err.field, values: body, notice: null });
    }
  });

  router.get('/groups/:id', requireSignedInPage, (req, res) =>
    showGroup(req, res, { notice: NOTICES[req.query.notice] ?? null })
  );

  router.post(
    '/groups/:id/join',
    groupAction((user, id) => groups.joinGroup(user, id), (id) => `/groups/${id}?notice=joined`)
  );
  router.post(
    '/groups/:id/leave',
    groupAction((user, id) => groups.leaveGroup(user, id), () => '/groups?notice=left')
  );
  router.post(
    '/groups/:id/delete',
    groupAction((user, id) => groups.deleteGroup(user, id), () => '/groups?notice=deleted')
  );

  // Study sessions. A wrong time or place is shown next to the form on the group page; who may
  // plan (only the owner) is decided in the study-sessions service.
  router.post('/groups/:id/sessions', async (req, res) => {
    const body = req.body ?? {};
    try {
      await studySessions.scheduleSession(req.user, idOf(req), body);
    } catch (err) {
      if (!(err instanceof AppError) || err.code !== 'invalid') throw err;
      return showGroup(req, res, { status: 400, sessionError: err.message, sessionField: err.field, sessionValues: body });
    }
    return res.redirect(`/groups/${idOf(req)}?notice=scheduled#sessions`);
  });

  router.post('/groups/:id/sessions/:sessionId/cancel', async (req, res) => {
    const groupId = await studySessions.cancelSession(req.user, Number(req.params.sessionId));
    res.redirect(`/groups/${groupId}?notice=cancelled#sessions`);
  });

  router.get('/groups/:id/edit', requireSignedInPage, async (req, res) => {
    const group = await groups.getGroup(req.user, idOf(req));
    if (group.viewerRole !== 'owner') throw new AppError('forbidden', 'Only the owner can change this group');
    res.render('group-edit', { title: `Edit ${group.title}`, group, error: null, values: editValues(group), notice: null });
  });

  router.post('/groups/:id/edit', async (req, res) => {
    const body = req.body ?? {};
    try {
      await groups.updateGroup(req.user, idOf(req), { ...body, topics: splitTopics(body.topics) });
      return res.redirect(`/groups/${idOf(req)}?notice=updated`);
    } catch (err) {
      if (!(err instanceof AppError) || err.code !== 'invalid') throw err;
      const group = await groups.getGroup(req.user, idOf(req));
      return res
        .status(statusFor(err))
        .render('group-edit', { title: `Edit ${group.title}`, group, error: err.message, errorField: err.field, values: body, notice: null });
    }
  });

  // JSON API over the same service functions.
  router.get('/api/groups', async (req, res) => {
    res.json({ groups: await groups.listOpenGroups(req.user, { topic: req.query.topic }) });
  });

  router.post('/api/groups', async (req, res) => {
    res.status(201).json({ group: await groups.createGroup(req.user, req.body ?? {}) });
  });

  router.get('/api/groups/:id', async (req, res) => {
    res.json({ group: await groups.getGroup(req.user, idOf(req)) });
  });

  router.patch('/api/groups/:id', async (req, res) => {
    res.json({ group: await groups.updateGroup(req.user, idOf(req), req.body ?? {}) });
  });

  router.delete('/api/groups/:id', async (req, res) => {
    await groups.deleteGroup(req.user, idOf(req));
    res.status(204).end();
  });

  router.get('/api/groups/:id/sessions', async (req, res) => {
    res.json({ sessions: await studySessions.listForGroup(req.user, idOf(req)) });
  });

  router.post('/api/groups/:id/sessions', async (req, res) => {
    res.status(201).json({ session: await studySessions.scheduleSession(req.user, idOf(req), req.body ?? {}) });
  });

  router.delete('/api/sessions/:sessionId', async (req, res) => {
    await studySessions.cancelSession(req.user, Number(req.params.sessionId));
    res.status(204).end();
  });

  router.get('/api/me/sessions', async (req, res) => {
    res.json({ sessions: await studySessions.listMine(req.user) });
  });

  // Joining is creating a membership; leaving is deleting your own.
  router.post('/api/groups/:id/members', async (req, res) => {
    res.status(201).json({ group: await groups.joinGroup(req.user, idOf(req)) });
  });

  router.delete('/api/groups/:id/members/me', async (req, res) => {
    await groups.leaveGroup(req.user, idOf(req));
    res.status(204).end();
  });

  return router;
}

module.exports = { groupsRoutes };
