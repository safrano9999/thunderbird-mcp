const test = require('node:test');
const assert = require('node:assert/strict');

process.env.THUNDERBIRD_API_NO_AUTOSTART = '1';
const bridge = require('../rest-bridge.cjs');

test('internal REST bridge uses the fixed 8089 port', () => {
  assert.equal(bridge.API_PORT, 8089);
  assert.equal(bridge.MAX_BODY_BYTES, 1024 * 1024);
});

test('REST bridge allows internal calls when no optional network token is configured', () => {
  delete process.env.THUNDERBIRD_API_TOKEN;
  assert.equal(bridge.authorized({ headers: {} }), true);
});

test('REST bridge enforces the optional network token', () => {
  process.env.THUNDERBIRD_API_TOKEN = 'test-token';
  assert.equal(bridge.authorized({ headers: { authorization: 'Bearer test-token' } }), true);
  assert.equal(bridge.authorized({ headers: { authorization: 'Bearer wrong-token' } }), false);
  delete process.env.THUNDERBIRD_API_TOKEN;
});
