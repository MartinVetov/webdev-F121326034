'use strict';

const crypto = require('node:crypto');
const { AppError } = require('./errors');
const users = require('../data/users');
const identities = require('../data/identities');
const { withTransaction } = require('../data/db');

const PROVIDER = 'google';
const TRANSACTION_TTL_MS = 10 * 60 * 1000;

const random = (bytes) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('base64url');
const hmac = (secret, value) => crypto.createHmac('sha256', secret).update(value).digest('base64url');

function sameText(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function invalid(message) {
  return new AppError('invalid', message);
}

function displayNameFor(profile) {
  const name = String(profile.name ?? '').trim() || profile.email.split('@')[0];
  return name.slice(0, 80);
}

// `google` is the provider client (src/integrations/google.js, or a fake in tests); this
// service never imports it. With no client the feature is off.
function createGoogleSignInService({ pool, auth, google, secret }) {
  const enabled = Boolean(google);

  // What the browser must bring back (state, PKCE verifier, nonce) travels in a cookie that is
  // signed with the server secret and expires after ten minutes. The browser cannot forge or edit it.
  function seal(transaction) {
    const payload = Buffer.from(JSON.stringify(transaction)).toString('base64url');
    return `${payload}.${hmac(secret, payload)}`;
  }

  function open(cookie) {
    const [payload, mac] = String(cookie ?? '').split('.');
    if (!payload || !mac || !sameText(mac, hmac(secret, payload))) return null;
    const transaction = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return transaction.expiresAt > Date.now() ? transaction : null;
  }

  function requireEnabled() {
    if (!enabled) throw new AppError('not_found', 'Google sign-in is not available');
  }

  // Step 1: where to send the browser, and the signed cookie to set before it leaves.
  // `linkTo` is the signed-in user who asked to connect Google to their own account; the
  // cookie remembers who that was, so the callback can only link to that same person.
  function begin({ linkTo = null } = {}) {
    requireEnabled();
    const state = random(16);
    const verifier = random(32);
    const nonce = random(16);
    const url = google.authorizationUrl({ state, codeChallenge: sha256(verifier), nonce });
    const transaction = { state, verifier, nonce, expiresAt: Date.now() + TRANSACTION_TTL_MS };
    if (linkTo) transaction.linkUserId = linkTo.id;
    return { url, cookie: seal(transaction) };
  }

  // Sign-in: who the Google account is. An account already linked signs in. An email that
  // belongs to an existing account is never linked here: the owner has to sign in with the
  // password and connect Google from the account page (`connect`), because local sign-up does
  // not prove that the person owns the email. Otherwise a verified email gets a new account.
  function resolveUser(profile) {
    return withTransaction(pool, async (client) => {
      await users.lockEmail(client, profile.email);
      const linked = await identities.findUser(client, { provider: PROVIDER, subject: profile.subject });
      if (linked) return linked;
      if (await users.findByEmail(client, profile.email)) {
        throw new AppError(
          'conflict',
          'An account with this email already exists. Sign in with your password, then connect Google on your Account page'
        );
      }
      if (!profile.emailVerified) {
        throw new AppError('forbidden', 'Google says your email address is not verified, so we cannot create an account from it');
      }
      const user = await users.insertUser(client, { email: profile.email, displayName: displayNameFor(profile), passwordHash: null });
      await identities.insert(client, { userId: user.id, provider: PROVIDER, subject: profile.subject });
      return user;
    });
  }

  // Connecting: the signed-in user links a Google account they just proved at Google. One
  // Google account per user, and a Google account belongs to one user only.
  function connect(userId, profile) {
    return withTransaction(pool, async (client) => {
      await identities.lockUser(client, userId);
      const linked = await identities.findUser(client, { provider: PROVIDER, subject: profile.subject });
      if (linked && linked.id === userId) return;
      if (linked) throw new AppError('conflict', 'This Google account is already connected to another account');
      if (await identities.findForUser(client, { userId, provider: PROVIDER })) {
        throw new AppError('conflict', 'Your account is already connected to a Google account');
      }
      await identities.insert(client, { userId, provider: PROVIDER, subject: profile.subject });
    });
  }

  // Whether the user has a Google account connected (for the account page).
  async function isConnected(user) {
    return Boolean(await identities.findForUser(pool, { userId: user.id, provider: PROVIDER }));
  }

  // Step 2: the browser is back from Google. Nothing is trusted until `state` matches the
  // signed cookie; only then is the code sent to Google, together with the PKCE verifier.
  // Answers `{ session }` for a sign-in, or `{ connected: true }` for a connect.
  async function complete({ code, state, error, cookie, currentUser = null }) {
    requireEnabled();
    if (error) throw invalid('Google sign-in was cancelled');
    const transaction = open(cookie);
    if (!transaction) throw invalid('Your Google sign-in expired. Please try again');
    if (typeof state !== 'string' || !sameText(state, transaction.state)) {
      throw invalid('Google sign-in could not be verified. Please try again');
    }
    if (typeof code !== 'string' || !code) throw invalid('Google did not send a sign-in code. Please try again');
    // A connect that started for one person finishes only in that person's session.
    if (transaction.linkUserId && currentUser?.id !== transaction.linkUserId) {
      throw new AppError('forbidden', 'Please sign in again, then connect Google from your Account page');
    }
    let profile;
    try {
      profile = await google.exchangeCode({ code, codeVerifier: transaction.verifier, nonce: transaction.nonce });
    } catch {
      throw invalid('Google sign-in failed. Please try again');
    }
    if (transaction.linkUserId) {
      await connect(transaction.linkUserId, profile);
      return { connected: true };
    }
    return { session: await auth.startSession(await resolveUser(profile)) };
  }

  return { enabled, begin, complete, isConnected };
}

module.exports = { createGoogleSignInService };
