'use strict';

// Services throw AppError. They know nothing about HTTP or MCP: a route handler maps `code`
// to a status, and the MCP server maps it to a tool result with isError: true.
const CODES = ['invalid', 'unauthenticated', 'forbidden', 'not_found', 'conflict'];

// `field` names the form field the error is about, so a page can mark that field and put the
// cursor there; it is null when the error is about the request as a whole.
class AppError extends Error {
  constructor(code, message, { field = null } = {}) {
    if (!CODES.includes(code)) throw new Error(`Unknown error code: ${code}`);
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.field = field;
  }
}

module.exports = { AppError, CODES };
