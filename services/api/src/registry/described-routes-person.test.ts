import type { ResolvedPrincipal } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import type { AuditEvent, AuditSink } from '../seams/seams.js';
import { patternApp } from '../testing/saved-pattern-rig.js';

const STARTED: ResolvedPrincipal = { id: '0192f000-0000-7000-8000-000000000003', displayName: 'A person', role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const WITHDRAWN: ResolvedPrincipal = { ...STARTED, grantsVersion: 2, grants: [] };
const ROLE_CHANGED: ResolvedPrincipal = { ...STARTED, role: 'viewer' };

const ROUTES = [
  ['/v1/sources/demo/profile', 'source.profile'],
  ['/v1/templates?sourceId=demo', 'template.list'],
  ['/v1/lookup/destinations?sourceId=demo', 'lookup.destinations'],
] as const;

async function started() {
  const person: { now: ResolvedPrincipal } = { now: STARTED };
  const events: AuditEvent[] = [];
  const sink: AuditSink = { record: (event) => (events.push(event), Promise.resolve()) };
  const { app } = await patternApp({ policy: createRolePolicy(), person: () => ({ ...STARTED }), personNow: () => person.now, queuedAudit: sink, readAudit: sink });
  return { app, person, events };
}

describe('an answer made from what the person may be told of a source, for a person whose access changed while the request ran', () => {
  it.each(ROUTES)('answers %s as a source that is not there once the source is lost, with one denied event under the action of the route', async (url, action) => {
    const { app, person, events } = await started();
    expect((await app.inject({ url })).statusCode).toBe(200);
    expect(events).toEqual([]);
    person.now = WITHDRAWN;
    const refused = await app.inject({ url });
    expect([refused.statusCode, refused.json()]).toMatchObject([404, { error: { code: 'NOT_FOUND' } }]);
    expect(events).toEqual([expect.objectContaining({ actorId: STARTED.id, action, result: 'denied', sourceId: 'demo' })]);
    await app.close();
  });

  it.each(ROUTES)('answers %s as changed access for a changed role', async (url) => {
    const { app, person } = await started();
    person.now = ROLE_CHANGED;
    const refused = await app.inject({ url });
    expect([refused.statusCode, refused.json()]).toMatchObject([409, { error: { code: 'CONFLICT', details: { reason: 'read-access-changed' } } }]);
    await app.close();
  });
});
