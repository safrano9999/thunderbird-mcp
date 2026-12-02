#!/usr/bin/env node
/**
 * Internal REST bridge for the Thunderbird MCP scan API.
 *
 * The extension owns the authenticated dynamic listener. This process exposes
 * a fixed container-internal port so sibling containers can call /api without
 * knowing the extension's rotating localhost port or token.
 */

const http = require('http');
// Reuse connection discovery without starting the stdio MCP bridge as a
// side-effect of loading this independent service.
process.env.THUNDERBIRD_MCP_NO_AUTOSTART = '1';
const {
  clearConnectionCache,
  isValidAuthToken,
  readConnectionInfo,
} = require('./mcp-bridge.cjs');

const API_PORT = 8089;
const MAX_BODY_BYTES = 1024 * 1024;
const RETRIES = 5;
const RETRY_DELAY_MS = 500;
const REQUEST_TIMEOUT_MS = 30000;

function configuredApiToken() {
  return String(process.env.THUNDERBIRD_API_TOKEN || '').trim();
}

function authorized(req) {
  const expected = configuredApiToken();
  if (!expected) return true;
  return req.headers.authorization === `Bearer ${expected}`;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function forward(path, method, body, connection) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1',
      port: connection.port,
      path,
      method,
      headers: {
        Authorization: `Bearer ${connection.token}`,
        ...(body.length ? {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
        } : {}),
      },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({
        statusCode: response.statusCode || 502,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }));
    });
    request.setTimeout(REQUEST_TIMEOUT_MS, () => {
      request.destroy(new Error('Thunderbird extension request timed out'));
    });
    request.on('error', reject);
    if (body.length) request.write(body);
    request.end();
  });
}

async function forwardWithDiscovery(path, method, body) {
  let lastError = null;
  for (let attempt = 0; attempt < RETRIES; attempt += 1) {
    const connection = readConnectionInfo();
    if (!connection || !Number.isInteger(connection.port) || !isValidAuthToken(connection.token)) {
      lastError = new Error('Thunderbird extension connection is not ready');
      await sleep(RETRY_DELAY_MS);
      continue;
    }
    try {
      const response = await forward(path, method, body, connection);
      if (response.statusCode !== 403) return response;
      lastError = new Error('Thunderbird extension rejected the connection token');
      clearConnectionCache();
    } catch (error) {
      lastError = error;
      clearConnectionCache();
    }
    await sleep(RETRY_DELAY_MS);
  }
  throw lastError || new Error('Thunderbird extension is unavailable');
}

function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': body.length,
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  if (!req.url || !req.url.startsWith('/api')) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }
  if (!authorized(req)) {
    sendJson(res, 401, { error: 'Invalid or missing API token' });
    return;
  }
  try {
    const body = req.method === 'POST' ? await readBody(req) : Buffer.alloc(0);
    const response = await forwardWithDiscovery(req.url, req.method || 'GET', body);
    const headers = {};
    if (response.headers['content-type']) headers['Content-Type'] = response.headers['content-type'];
    res.writeHead(response.statusCode, { ...headers, 'Cache-Control': 'no-store' });
    res.end(response.body);
  } catch (error) {
    sendJson(res, error.statusCode || 503, { error: error.message || 'Thunderbird extension unavailable' });
  }
});

function startServer() {
  server.listen(API_PORT, '0.0.0.0', () => {
    console.log(`Thunderbird internal API bridge listening on ${API_PORT}`);
  });
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  process.on('SIGINT', () => server.close(() => process.exit(0)));
  return server;
}

if (require.main === module && process.env.THUNDERBIRD_API_NO_AUTOSTART !== '1') startServer();

module.exports = {
  API_PORT,
  MAX_BODY_BYTES,
  authorized,
  startServer,
};

