'use strict';

// Services throw AppError. They know nothing about HTTP or MCP: a route handler maps `code`
// to a status, and the MCP server maps it to a tool result with isError: true.
const CODES = ['invalid', 'unauthenticated', 'forbidden', 'not_found', 'conflict'];

class AppError extends Error {
  constructor(code, message) {
    if (!CODES.includes(code)) throw new Error(`Unknown error code: ${code}`);
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}

module.exports = { AppError, CODES };
