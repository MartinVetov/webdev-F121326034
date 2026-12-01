'use strict';

const { createPool } = require('../src/data/db');
const { migrate } = require('../src/data/migrate');
const { createContainer } = require('../src/container');
const { createApp } = require('../src/app');

// Tests run against a real, empty Postgres database named by DATABASE_URL_TEST.
// Files run one at a time (--test-concurrency=1) because they share it.
async function openDb() {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error('DATABASE_URL_TEST is not set. See .env.example.');
  const pool = createPool(url);
  await migrate(pool);
  return pool;
}

async function resetDb(pool) {
  await pool.query('TRUNCATE users, topics RESTART IDENTITY CASCADE');
}

async function count(pool, table, where = 'TRUE', params = []) {
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params);
  return rows[0].n;
}

async function startApp(pool, options) {
  const container = createContainer(pool, options);
  const server = createApp(container).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  return { ...container, base, close: () => new Promise((resolve) => server.close(resolve)) };
}

// A tiny HTTP client: no redirects followed, cookies kept by hand.
async function request(base, path, { method = 'GET', form, json, cookie } = {}) {
  const headers = {};
  let body;
  if (form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(form).toString();
  }
  if (json) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(json);
  }
  if (cookie) headers.cookie = cookie;
  const res = await fetch(base + path, { method, headers, body, redirect: 'manual' });
  const setCookie = res.headers.getSetCookie();
  const sid = setCookie.find((c) => c.startsWith('sid='));
  return {
    status: res.status,
    location: res.headers.get('location'),
    setCookie,
    cookie: sid ? sid.split(';')[0] : null,
    text: await res.text(),
  };
}

module.exports = { openDb, resetDb, count, startApp, request };
