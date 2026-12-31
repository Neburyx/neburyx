import { rmSync } from 'node:fs';
import pino from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

describe('GET /v1/admin/settings where nobody signs in', () => {
  it('refuses the local workspace and reads no setting', async () => {
    let reads = 0;
    const store = { ...memoryAppStore(), readSettings: async () => (reads++, {}) };
    const app = await buildApp({ webRoot, logger: pino({ level: 'silent' }), store });
    const response = await app.inject({ method: 'GET', url: '/v1/admin/settings' });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('ACCESS_DENIED');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).not.toContain('features.');
    expect(reads).toBe(0);
    await app.close();
  });
});

describe('GET /v1/admin/ai-data where nobody signs in', () => {
  it('refuses the local workspace and asks the extension for nothing', async () => {
    let asked = 0;
    const extension = { name: 'stand-in', routeGroups: [], aiDataFacts: () => (asked++, { provider: { name: 'anthropic' as const, host: 'api.anthropic.com' }, models: {}, examples: [] }) };
    const app = await buildApp({ webRoot, logger: pino({ level: 'silent' }), store: memoryAppStore(), extension });
    const response = await app.inject({ method: 'GET', url: '/v1/admin/ai-data' });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('ACCESS_DENIED');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).not.toContain('anthropic');
    expect(asked).toBe(0);
    await app.close();
  });
});
