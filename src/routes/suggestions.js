'use strict';

const express = require('express');
const { AppError } = require('../services/errors');
const { NOTICES, statusFor, requireSignedInPage } = require('../http');

function suggestionsRoutes({ suggestions }) {
  const router = express.Router();

  const render = (res, { topicsValue, result = null, error = null, errorField = null, notice = null, status = 200 }) =>
    res.status(status).render('suggestions', { title: 'Suggestions', topicsValue, result, error, errorField, notice });

  router.get('/suggestions', requireSignedInPage, async (req, res) => {
    const interests = await suggestions.getInterests(req.user);
    render(res, { topicsValue: interests.join(', '), notice: NOTICES[req.query.notice] ?? null });
  });

  router.post('/suggestions/interests', async (req, res) => {
    const typed = String((req.body ?? {}).topics ?? '');
    try {
      await suggestions.setInterests(req.user, typed.split(','));
      return res.redirect('/suggestions?notice=interests');
    } catch (err) {
      if (!(err instanceof AppError) || err.code !== 'invalid') throw err;
      return render(res, { topicsValue: typed, error: err.message, errorField: err.field, status: statusFor(err) });
    }
  });

  // Asking is a POST: it can call a paid or rate-limited model, so a link or a prefetch must not.
  router.post('/suggestions', async (req, res) => {
    const result = await suggestions.suggest(req.user);
    render(res, { topicsValue: result.interests.join(', '), result });
  });

  // JSON API over the same service functions.
  router.get('/api/me/topics', async (req, res) => {
    res.json({ topics: await suggestions.getInterests(req.user) });
  });

  router.put('/api/me/topics', async (req, res) => {
    res.json({ topics: await suggestions.setInterests(req.user, (req.body ?? {}).topics) });
  });

  router.post('/api/suggestions', async (req, res) => {
    res.json(await suggestions.suggest(req.user));
  });

  return router;
}

module.exports = { suggestionsRoutes };
