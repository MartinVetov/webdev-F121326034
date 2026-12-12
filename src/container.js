'use strict';

const { createAuthService } = require('./services/auth');
const { createGroupsService } = require('./services/groups');
const { createGoogleSignInService } = require('./services/google-signin');
const { createSuggestionsService } = require('./services/suggestions');
const { createStudySessionsService } = require('./services/study-sessions');

// The one place that wires services to a database pool. Routes and the MCP server both
// receive the result, so both reach the same rules.
//   google        provider client for Google sign-in, or null when it is not configured
//   sessionSecret signs the short-lived Google sign-in cookie
//   model         provider client for suggestions, or null (topic matching is used instead)
//   modelTimeoutMs  how long to wait for the model (default 5 seconds)
//   timeZone      where session times are typed and shown (default Europe/Sofia)
//   now           the clock for study sessions (tests fix it)
function createContainer(pool, { google = null, sessionSecret = '', model = null, modelTimeoutMs, timeZone, now } = {}) {
  const auth = createAuthService({ pool });
  return {
    pool,
    services: {
      auth,
      groups: createGroupsService({ pool }),
      googleSignIn: createGoogleSignInService({ pool, auth, google, secret: sessionSecret }),
      suggestions: createSuggestionsService({ pool, model, timeoutMs: modelTimeoutMs }),
      studySessions: createStudySessionsService({ pool, timeZone, now }),
    },
  };
}

module.exports = { createContainer };
