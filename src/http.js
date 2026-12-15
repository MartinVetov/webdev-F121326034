'use strict';

const { AppError } = require('./services/errors');

const COOKIE = 'sid';
const STATUS = { invalid: 400, unauthenticated: 401, forbidden: 403, not_found: 404, conflict: 409 };
const NOTICES = {
  created: 'Group created.',
  welcome: 'Welcome to Study Groups.',
  signedout: 'You have signed out.',
  joined: 'You joined this group.',
  left: 'You left the group.',
  updated: 'Group updated.',
  interests: 'Your topics were saved.',
  deleted: 'Group deleted.',
  scheduled: 'Session planned.',
  cancelled: 'Session cancelled.',
  googleconnected: 'Your Google account is connected. You can now sign in with Google.',
};

function statusFor(err) {
  return err instanceof AppError ? STATUS[err.code] : 500;
}

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return decodeURIComponent(part.slice(at + 1).trim());
  }
  return null;
}

// HttpOnly keeps the token away from page scripts, SameSite=Lax keeps it off cross-site
// form posts, and Secure keeps it off plain http in production.
function setSessionCookie(res, token, expiresAt) {
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: expiresAt,
  });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE, { path: '/' });
}

// Puts the signed-in user (or null) on req.user and in the templates as `user`.
function loadUser(auth) {
  return async (req, res, next) => {
    req.sessionToken = readCookie(req, COOKIE);
    req.user = await auth.authenticate(req.sessionToken);
    res.locals.user = req.user;
    next();
  };
}

function requireSignedInPage(req, res, next) {
  if (!req.user) return res.redirect('/signin');
  return next();
}

// The heading of the error page, by status; the sentence under it comes from the error.
const ERROR_HEADINGS = {
  400: 'Please check what you sent',
  403: 'You cannot do that',
  404: 'Page not found',
  409: 'That did not work',
  500: 'Something went wrong',
};

// Last stop for errors: a sentence for people, JSON for /api, and no stack trace either way.
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = statusFor(err);
  const message = status === 500 ? 'Something went wrong. Please try again.' : err.message;
  if (status === 500) console.error(err.message);
  if (req.path.startsWith('/api/')) return res.status(status).json({ error: message });
  if (status === 401) return res.redirect('/signin');
  const heading = ERROR_HEADINGS[status] ?? 'Something went wrong';
  return res.status(status).render('error', { title: heading, heading, message, notice: null });
}

// Basic security headers on every response. Everything the pages load comes from this site;
// forms may also lead to Google, because "Connect Google" posts here and is redirected there.
function securityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' https://accounts.google.com",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  if (process.env.NODE_ENV === 'production') res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
}

module.exports = {
  securityHeaders,
  NOTICES,
  statusFor,
  readCookie,
  setSessionCookie,
  clearSessionCookie,
  loadUser,
  requireSignedInPage,
  errorHandler,
};
