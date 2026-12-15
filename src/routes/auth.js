'use strict';

const express = require('express');
const { AppError } = require('../services/errors');
const { NOTICES, statusFor, setSessionCookie, clearSessionCookie } = require('../http');

// Route handlers only read the request and turn a result into a response.
// Every rule lives in the auth service.
function authRoutes({ auth }) {
  const router = express.Router();

  const page = (view, title) => (req, res) => {
    if (req.user) return res.redirect('/groups');
    return res.render(view, { title, error: null, values: {}, notice: NOTICES[req.query.notice] ?? null });
  };

  const submit = (view, title, action) => async (req, res) => {
    const body = req.body ?? {};
    try {
      const { token, expiresAt } = await action(body);
      setSessionCookie(res, token, expiresAt);
      return res.redirect('/groups?notice=welcome');
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      return res
        .status(statusFor(err))
        .render(view, { title, error: err.message, errorField: err.field, values: { email: body.email, displayName: body.displayName }, notice: null });
    }
  };

  router.get('/signin', page('signin', 'Sign in'));
  router.get('/signup', page('signup', 'Create an account'));
  router.post('/signin', submit('signin', 'Sign in', (body) => auth.signIn(body)));
  router.post('/signup', submit('signup', 'Create an account', (body) => auth.signUp(body)));

  router.post('/signout', async (req, res) => {
    await auth.signOut(req.sessionToken);
    clearSessionCookie(res);
    res.redirect('/signin?notice=signedout');
  });

  return router;
}

module.exports = { authRoutes };
