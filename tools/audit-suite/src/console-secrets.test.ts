import { describe, expect, it } from 'vitest';
import { secretsIn, surfacesOf } from './console-secrets.js';

const SECRET = 'qzmk-canary';
const secrets = { canary: SECRET };
const plain = { statusCode: 200, body: '{}', headers: {} };
const ITEMS = (more: object) => JSON.stringify({ items: [{ connection: { host: SECRET }, ...more }] });

describe('the sweep of the console for secrets', () => {
  it.each([
    ['an answer', surfacesOf('x', 'GET /v1/admin/users', { ...plain, body: `{"note":"${SECRET}"}` })],
    ['a header', surfacesOf('x', 'GET /v1/admin/users', { ...plain, headers: { 'x-note': SECRET } })],
    ['a CSV, percent-encoded', surfacesOf('x', 'GET /v1/exports/:id/download', { ...plain, body: `a,b\r\n1,${SECRET.replace('-', '%2D')}\r\n` })],
    ['a log line, in base64', [{ where: 'the application log', text: `{"msg":"${Buffer.from(SECRET).toString('base64')}"}` }]],
    ['another field of the list of sources', surfacesOf('x', 'GET /v1/admin/sources', { ...plain, body: ITEMS({ name: SECRET }) })],
    ['a connection field of another list', surfacesOf('x', 'GET /v1/admin/users', { ...plain, body: ITEMS({}) })],
    ['a second field beside a link', surfacesOf('x', 'POST /v1/admin/users', { ...plain, body: `{"link":"${SECRET}","id":"${SECRET}"}` })],
  ])('finds a secret in %s', (_where, surfaces) => {
    expect(secretsIn(surfaces, secrets)).toEqual([expect.stringContaining('holds the canary')]);
  });

  it('allows the connection field of the list of sources and the link of the answer that issues it', () => {
    const allowed = [...surfacesOf('x', 'GET /v1/admin/sources', { ...plain, body: ITEMS({}) }), ...surfacesOf('x', 'POST /v1/admin/users', { ...plain, body: `{"link":"${SECRET}"}` })];
    expect(secretsIn(allowed, secrets)).toEqual([]);
  });
});
