'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AppError, CODES } = require('../src/services/errors');

test('an AppError carries its code and message', () => {
  const err = new AppError('conflict', 'This group is full');
  assert.equal(err.code, 'conflict');
  assert.equal(err.message, 'This group is full');
  assert.ok(err instanceof Error);
});

test('every documented code can be used', () => {
  for (const code of CODES) assert.equal(new AppError(code, 'x').code, code);
});

test('an unknown code is a programming error and is refused', () => {
  assert.throws(() => new AppError('teapot', 'x'), /Unknown error code/);
});
