'use strict';

const crypto = require('node:crypto');

// The only file that knows Google's addresses and token format.
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const TIMEOUT_MS = 5000;
const KEYS_TTL_MS = 60 * 60 * 1000;

function decodePart(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

function createGoogleClient({ clientId, clientSecret, redirectUri, fetchImpl = fetch, now = Date.now }) {
  let keys = null;
  let keysFetchedAt = 0;

  // Google's public signing keys, kept for an hour. A key id we do not know forces one refresh.
  async function keyFor(kid) {
    const stale = !keys || now() - keysFetchedAt > KEYS_TTL_MS;
    if (stale || !keys.has(kid)) {
      const res = await fetchImpl(JWKS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`Google keys endpoint answered ${res.status}`);
      keys = new Map((await res.json()).keys.map((jwk) => [jwk.kid, jwk]));
      keysFetchedAt = now();
    }
    const jwk = keys.get(kid);
    if (!jwk) throw new Error('The ID token was signed with an unknown key');
    return crypto.createPublicKey({ key: jwk, format: 'jwk' });
  }

  // Checks signature (RS256 only), issuer, audience, expiry and nonce. Anything wrong throws.
  async function verifyIdToken(idToken, expectedNonce) {
    const parts = String(idToken).split('.');
    if (parts.length !== 3) throw new Error('The ID token is not a JWT');
    const header = decodePart(parts[0]);
    if (header.alg !== 'RS256') throw new Error('The ID token must be signed with RS256');
    const publicKey = await keyFor(header.kid);
    const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
    if (!crypto.verify('RSA-SHA256', signed, publicKey, Buffer.from(parts[2], 'base64url'))) {
      throw new Error('The ID token signature is not valid');
    }
    const claims = decodePart(parts[1]);
    if (!ISSUERS.includes(claims.iss)) throw new Error('The ID token has the wrong issuer');
    if (claims.aud !== clientId) throw new Error('The ID token is for a different app');
    if (!(claims.exp * 1000 > now())) throw new Error('The ID token has expired');
    if (claims.nonce !== expectedNonce) throw new Error('The ID token nonce does not match');
    if (!claims.sub || !claims.email) throw new Error('The ID token has no subject or email');
    return {
      subject: String(claims.sub),
      email: String(claims.email),
      emailVerified: claims.email_verified === true,
      name: claims.name,
    };
  }

  return {
    // `state` guards against forged callbacks, the PKCE challenge binds the code to this browser,
    // and the nonce binds the ID token to this sign-in.
    authorizationUrl({ state, codeChallenge, nonce }) {
      const url = new URL(AUTH_URL);
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: 'openid email profile',
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      }).toString();
      return url.toString();
    },

    // The client secret is sent from the server only. It never reaches a page or a browser.
    async exchangeCode({ code, codeVerifier, nonce }) {
      const res = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: codeVerifier,
        }).toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Google token endpoint answered ${res.status}`);
      return verifyIdToken((await res.json()).id_token, nonce);
    },
  };
}

module.exports = { createGoogleClient };
