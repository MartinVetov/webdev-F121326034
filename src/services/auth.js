'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { AppError } = require('./errors');
const users = require('../data/users');
const sessions = require('../data/sessions');

const scrypt = promisify(crypto.scrypt);
const KEY_LENGTH = 64;
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

// scrypt is memory-hard, so guessing is slow and cannot be sped up much with special hardware.
// The salt is random per password, so two users with the same password get different hashes.
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH);
  return `scrypt:${salt.toString('hex')}:${key.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [, saltHex, keyHex] = stored.split(':');
  const expected = Buffer.from(keyHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// Checked against when the email is unknown or the account has no password, so those
// requests cost the same time as a real one.
const DUMMY_HASH = hashPassword('not-a-real-password');

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function publicUser(user) {
  return { id: user.id, email: user.email, displayName: user.displayName };
}

function cleanEmail(email) {
  const value = String(email ?? '').trim();
  if (value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    throw new AppError('invalid', 'Enter a valid email address', { field: 'email' });
  }
  return value;
}

function cleanName(displayName) {
  const value = String(displayName ?? '').trim();
  if (value.length < 1 || value.length > 80) {
    throw new AppError('invalid', 'Enter a name of 1 to 80 characters', { field: 'displayName' });
  }
  return value;
}

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new AppError('invalid', 'Use a password of 8 to 128 characters', { field: 'password' });
  }
}

function createAuthService({ pool }) {
  async function startSession(user) {
    // The cookie holds a random token; the database holds only its hash, so a leaked
    // table cannot be replayed as cookies.
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_MS);
    await sessions.insert(pool, { tokenHash: sha256(token), userId: user.id, expiresAt });
    return { user: publicUser(user), token, expiresAt };
  }

  async function signUp({ email, password, displayName }) {
    const cleanedEmail = cleanEmail(email);
    const name = cleanName(displayName);
    checkPassword(password);
    const passwordHash = await hashPassword(password);
    const user = await users.insertUser(pool, { email: cleanedEmail, displayName: name, passwordHash });
    if (!user) throw new AppError('conflict', 'An account with this email already exists', { field: 'email' });
    return startSession(user);
  }

  async function signIn({ email, password }) {
    const user = await users.findByEmail(pool, String(email ?? '').trim());
    const stored = user?.passwordHash ?? null;
    const matches = await verifyPassword(String(password ?? ''), stored ?? (await DUMMY_HASH));
    if (!user || !stored || !matches) throw new AppError('unauthenticated', 'Wrong email or password');
    return startSession(user);
  }

  // The user behind a session token, or null for a missing, unknown or expired token.
  async function authenticate(token) {
    if (!token) return null;
    const user = await sessions.findUserByTokenHash(pool, sha256(token));
    return user ? publicUser(user) : null;
  }

  async function signOut(token) {
    if (token) await sessions.remove(pool, sha256(token));
  }

  return { signUp, signIn, authenticate, signOut, startSession };
}

module.exports = { createAuthService, hashPassword, verifyPassword };
