import { savedPatternSchema, type ResolvedPrincipal } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { oneStepRow } from '../testing/pattern-fixtures.js';
import { DEFINITION, patternApp, type PatternApp } from '../testing/saved-pattern-rig.js';

const STARTED: ResolvedPrincipal = { id: '0192f000-0000-7000-8000-000000000003', displayName: 'A person', role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const CHANGED: ResolvedPrincipal = { ...STARTED, grantsVersion: 2, grants: [...(STARTED.grants ?? []), { sourceId: 'second', viewSensitive: false }] };
const ANCHOR = { entityType: 'maker', stableId: 'W-1' };
const RUN_KEY = 'a-key-of-sixteen-characters';

const answer = (call: ExecuteCall): Promise<ExecuteOutcome> =>
  Promise.resolve({ status: 'rows', rows: call.templateId === 'pattern-count' ? [{ matches: 1, bounded: false, stopListed: false, supernodes: 0 }] : [oneStepRow('W-1', 'W-2')] });

/** The application with one saved pattern, and one person the test can change between a request's arrival and its write. */
async function started() {
  const person: { now: ResolvedPrincipal } = { now: STARTED };
  const context = await patternApp({ policy: createRolePolicy(), person: () => STARTED, personNow: () => person.now, answer });
  const made = await context.app.inject({ method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', kind: 'definition', name: 'A pattern', definition: DEFINITION } });
  const { id } = savedPatternSchema.parse(made.json());
  return { context, person, id };
}
type Held = Awaited<ReturnType<typeof started>>;

const stateOf = async ({ context }: Held) => ({
  patterns: context.store.patternRows.map((row) => ({ name: row.name, version: row.version, visibility: row.visibility, lastRunAt: row.lastRunAt })),
  events: context.store.patternEvents.length,
  preferences: await context.store.readPreferences(STARTED.id),
});

const send = (context: PatternApp, method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, headers: Record<string, string> = {}) =>
  context.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });

const WRITES: readonly (readonly [string, (held: Held) => ReturnType<typeof send>])[] = [
  ['a pattern saved', ({ context }) => send(context, 'POST', '/v1/patterns', { sourceId: 'demo', kind: 'definition', name: 'Another', definition: DEFINITION })],
  ['a pattern renamed', ({ context, id }) => send(context, 'PUT', `/v1/patterns/${id}`, { expectedVersion: 1, name: 'Renamed' })],
  ['a pattern shared', ({ context, id }) => send(context, 'PUT', `/v1/patterns/${id}`, { expectedVersion: 1, visibility: 'shared' })],
  ['a pattern copied', ({ context, id }) => send(context, 'POST', `/v1/patterns/${id}/copy`)],
  ['a pattern deleted', ({ context, id }) => send(context, 'DELETE', `/v1/patterns/${id}`, undefined, { 'if-match': '"1"' })],
  ['preferences written', ({ context }) => send(context, 'PUT', '/v1/me/preferences', { preferences: { tour: 'completed' } })],
  ['the time of a saved run', ({ context, id }) => send(context, 'POST', `/v1/patterns/${id}/run`, { anchor: ANCHOR }, { 'idempotency-key': RUN_KEY })],
];

describe('a write of a saved pattern or a preference by a person whose access changed while the request ran', () => {
  it.each(WRITES)('refuses %s and writes nothing', async (_name, write) => {
    const held = await started();
    const before = await stateOf(held);
    held.person.now = CHANGED;
    const refused = await write(held);
    expect([refused.statusCode, refused.json()]).toMatchObject([409, { error: { code: 'CONFLICT', details: { reason: 'read-access-changed' } } }]);
    expect(await stateOf(held)).toEqual(before);
    // nothing of the refusal is kept, so the same request, key and all, is carried out once nothing changes
    held.person.now = STARTED;
    const given = await write(held);
    expect(given.statusCode, given.body).toBeLessThan(300);
    expect(given.headers['idempotent-replay']).toBeUndefined();
    expect(await stateOf(held)).not.toEqual(before);
    await held.context.app.close();
  });
});
