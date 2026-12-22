import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import type { AuditEvent, ProfileExtension } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import pino from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { Principal } from '../seams/seams.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const thread = `/v1/assistant/investigations/${randomUUID()}/thread`;
const fallbacks = [
  { method: 'POST' as const, url: '/v1/assistant/turns' },
  { method: 'GET' as const, url: thread },
  { method: 'POST' as const, url: `${thread}/clear` },
];

const emptyExtension: ProfileExtension = { name: 'agent-alone', routeGroups: [] };

async function server(role: NonNullable<Principal['role']>, deployment: { readonly extension?: ProfileExtension; readonly agentOnly?: boolean }) {
  const events: AuditEvent[] = [];
  const principal: Principal = { id: randomUUID(), displayName: 'Synthetic Person', role, grants: [], grantsVersion: 0 };
  const app = await buildApp({
    webRoot,
    logger: pino({ level: 'silent' }),
    store: memoryAppStore(),
    seams: { ...communitySeams(), policy: createRolePolicy(), principals: { resolve: async () => principal }, audit: { record: async (event) => void events.push(event) } },
    ...deployment,
  });
  return { app, events };
}

describe.each([
  ['no AI code', {}],
  ['the AI code loaded for the agent alone', { extension: emptyExtension, agentOnly: true }],
])('the Assistant paths with %s', (_label, deployment) => {
  it.each(fallbacks)('refuse a Viewer on $method $url by role and record it', async ({ method, url }) => {
    const { app, events } = await server('viewer', deployment);
    const response = await app.inject({ method, url, payload: method === 'POST' ? {} : undefined });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toMatchObject({ code: 'ACCESS_DENIED', details: { reason: 'role-not-allowed' } });
    expect(events).toEqual([expect.objectContaining({ action: 'ai.route_refused', result: 'denied', actorRole: 'viewer' })]);
    await app.close();
  });

  it.each(fallbacks)('tell an Investigator on $method $url that the feature is off, as before', async ({ method, url }) => {
    const { app, events } = await server('investigator', deployment);
    const response = await app.inject({ method, url, payload: method === 'POST' ? {} : undefined });
    expect(response.json().error).toMatchObject({ code: 'ACCESS_DENIED', details: { reason: 'ai-off' } });
    expect(events).toEqual([]);
    await app.close();
  });
});
