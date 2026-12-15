'use strict';

const { createPool } = require('./data/db');
const { migrate } = require('./data/migrate');
const { createContainer } = require('./container');
const { createApp } = require('./app');
const { createGoogleClient } = require('./integrations/google');
const { createGeminiClient } = require('./integrations/gemini');

// Google sign-in is on only when both its id and secret are set; without them the button is hidden.
function googleFromEnv(env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
  if (!env.SESSION_SECRET || env.SESSION_SECRET === 'change-me') {
    throw new Error('Set SESSION_SECRET to a long random value to use Google sign-in');
  }
  const base = (env.PUBLIC_BASE_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, '');
  return createGoogleClient({
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: `${base}/auth/google/callback`,
  });
}

// The model feature is on only when a key is set; without one the app still works by topic matching.
function modelFromEnv(env) {
  if (!env.GEMINI_API_KEY) return null;
  return createGeminiClient({ apiKey: env.GEMINI_API_KEY, model: env.MODEL_NAME || 'gemini-3.5-flash-lite' });
}

async function main() {
  const pool = createPool();
  const applied = await migrate(pool);
  if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);
  const google = googleFromEnv(process.env);
  const model = modelFromEnv(process.env);
  const container = createContainer(pool, { google, sessionSecret: process.env.SESSION_SECRET, model });
  const port = Number(process.env.PORT) || 3000;
  createApp(container).listen(port, () => {
    console.log(`Study Groups listening on port ${port}`);
    console.log(google ? 'Google sign-in is on' : 'Google sign-in is off (no client id and secret)');
    console.log(model ? 'Model suggestions are on' : 'Model suggestions are off (no API key): using topic matching');
  });
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
