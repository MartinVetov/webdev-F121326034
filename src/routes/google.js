'use strict';

const express = require('express');
const { AppError } = require('../services/errors');
const { NOTICES, statusFor, readCookie, setSessionCookie, requireSignedInPage } = require('../http');

const TX_COOKIE = 'g_tx';
const TX_PATH = '/auth/google';

function googleRoutes({ googleSignIn }) {
  const router = express.Router();

  const clearTransaction = (res) => res.clearCookie(TX_COOKIE, { path: TX_PATH });

  const sendToGoogle = (res, { url, cookie }) => {
    res.cookie(TX_COOKIE, cookie, {
      httpOnly: true,
      sameSite: 'lax', // sent when Google sends the browser back, not on cross-site posts
      secure: process.env.NODE_ENV === 'production',
      path: TX_PATH,
      maxAge: 10 * 60 * 1000,
    });
    res.redirect(url);
  };

  router.get('/auth/google', (req, res) => sendToGoogle(res, googleSignIn.begin()));

  // Connecting Google to the signed-in account. A POST, so a link on another site cannot start it.
  router.post('/auth/google/connect', requireSignedInPage, (req, res) => sendToGoogle(res, googleSignIn.begin({ linkTo: req.user })));

  router.get('/auth/google/callback', async (req, res) => {
    const { code, state, error } = req.query;
    try {
      const result = await googleSignIn.complete({ code, state, error, cookie: readCookie(req, TX_COOKIE), currentUser: req.user });
      clearTransaction(res);
      if (result.connected) return res.redirect('/account?notice=googleconnected');
      setSessionCookie(res, result.session.token, result.session.expiresAt);
      return res.redirect('/groups?notice=welcome');
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      clearTransaction(res);
      if (req.user) {
        return res.status(statusFor(err)).render('account', { title: 'Account', error: err.message, notice: null, googleConnected: await googleSignIn.isConnected(req.user) });
      }
      return res.status(statusFor(err)).render('signin', { title: 'Sign in', error: err.message, values: {}, notice: null });
    }
  });

  router.get('/account', requireSignedInPage, async (req, res) => {
    const googleConnected = googleSignIn.enabled ? await googleSignIn.isConnected(req.user) : false;
    res.render('account', { title: 'Account', error: null, notice: NOTICES[req.query.notice] ?? null, googleConnected });
  });

  return router;
}

module.exports = { googleRoutes };
