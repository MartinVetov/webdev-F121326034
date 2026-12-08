'use strict';

const path = require('node:path');
const express = require('express');
const { AppError } = require('./services/errors');
const { loadUser, errorHandler, securityHeaders } = require('./http');
const { authRoutes } = require('./routes/auth');
const { groupsRoutes } = require('./routes/groups');
const { googleRoutes } = require('./routes/google');
const { suggestionsRoutes } = require('./routes/suggestions');

// Builds the Express app. The services are passed in, so tests can hand in their own and
// nothing here reads the environment.
function createApp({ services }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  app.use(express.static(path.join(__dirname, '..', 'public')));

  // Used by the host to see that the service is awake. No session, no rules, no data.
  app.get('/health', (req, res) => res.json({ ok: true }));

  app.use(loadUser(services.auth));
  // The current path, so the navigation can mark the page you are on.
  app.use((req, res, next) => {
    res.locals.path = req.path;
    next();
  });
  app.use((req, res, next) => {
    res.locals.googleEnabled = services.googleSignIn.enabled;
    next();
  });
  app.use(authRoutes(services));
  app.use(googleRoutes(services));
  app.use(groupsRoutes(services));
  app.use(suggestionsRoutes(services));
  app.use((req, res, next) => next(new AppError('not_found', 'That page does not exist.')));
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
