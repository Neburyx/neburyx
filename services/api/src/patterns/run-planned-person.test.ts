import { savedPatternSchema, type ResolvedPrincipal } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { LINKED_PRESET, linkedRow } from '../testing/linked-entities-fixtures.js';
import { oneStepRow } from '../testing/pattern-fixtures.js';
import { codeOf, DEFINITION, patternApp, recordingAudit, type PatternApp } from '../testing/saved-pattern-rig.js';

const STARTED: ResolvedPrincipal = { id: '0192f000-0000-7000-8000-000000000003', displayName: 'A person', role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const CHANGED: ResolvedPrincipal = { ...STARTED, grantsVersion: 2, grants: [...(STARTED.grants ?? []), { sourceId: 'second', viewSensitive: false }] };
const WITHDRAWN: ResolvedPrincipal = { ...STARTED, grantsVersion: 2, grants: [] };
const ANCHOR = { entityType: 'maker', stableId: 'W-1' };

const answer = (call: ExecuteCall): Promise<ExecuteOutcome> =>
  Promise.resolve({
    status: 'rows',
    rows:
      call.templateId === 'pattern-count'
        ? [{ matches: 1, bounded: false, stopListed: false, supernodes: 0 }]
        : call.templateId === 'linked-entities-count'
          ? [{ matches: 1, frontierBounded: false, supernodeSkipped: false }]
          : call.templateId === 'linked-entities'
            ? [linkedRow({ anchor: 'W-1', match: 'W-2' })]
            : [oneStepRow('W-1', 'W-2')],
  });

/** The application with a saved definition and a saved preset run, and one person the test can change between a request's arrival and its read. */
async function started() {
  const person: { now: ResolvedPrincipal | undefined } = { now: STARTED };
  const reads = recordingAudit();
  const context = await patternApp({ policy: createRolePolicy(), person: () => STARTED, personNow: () => person.now, answer, readAudit: reads.sink });
  const save = async (body: object): Promise<string> => savedPatternSchema.parse((await context.app.inject({ method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', ...body } })).json()).id;
  const definition = await save({ kind: 'definition', name: 'A definition', definition: DEFINITION });
  const preset = await save({ kind: 'preset-run', name: 'A preset run', presetId: LINKED_PRESET.id, params: { maxHops: 1 } });
  return { context, person, reads, ids: { definition, preset } };
}
type Held = Awaited<ReturnType<typeof started>>;

let keys = 0;
const post = (context: PatternApp, url: string, payload: object) => context.app.inject({ method: 'POST', url, payload, headers: { 'idempotency-key': `a-planned-run-key-${String(++keys).padStart(8, '0')}` } });

const RUNS: readonly (readonly [string, (held: Held) => ReturnType<typeof post>])[] = [
  ['a run of a definition', ({ context }) => post(context, '/v1/patterns/run', { sourceId: 'demo', definition: DEFINITION, anchor: ANCHOR })],
  ['a continued run of a definition', ({ context }) => post(context, '/v1/patterns/run', { sourceId: 'demo', definition: DEFINITION, anchor: ANCHOR, continue: true })],
  ['a run of a preset', ({ context }) => post(context, `/v1/templates/${LINKED_PRESET.id}/run`, { sourceId: 'demo', params: { ref: ANCHOR } })],
  ['a continued run of a preset', ({ context }) => post(context, `/v1/templates/${LINKED_PRESET.id}/run`, { sourceId: 'demo', params: { ref: ANCHOR }, continue: true })],
  ['a saved definition', ({ context, ids }) => post(context, `/v1/patterns/${ids.definition}/run`, { anchor: ANCHOR })],
  ['a saved preset run', ({ context, ids }) => post(context, `/v1/patterns/${ids.preset}/run`, { anchor: ANCHOR })],
];

describe.each(RUNS)('%s by a person whose access changed once the run was planned', (_name, run) => {
  it('is a conflict to try again and reads nothing, and is carried out when nothing changes', async () => {
    const held = await started();
    held.person.now = CHANGED;
    const refused = await run(held);
    expect([refused.statusCode, refused.json()]).toMatchObject([409, { error: { code: 'CONFLICT', details: { reason: 'read-access-changed' } } }]);
    expect(held.context.executor.calls).toEqual([]);
    expect(held.context.store.patternRows.map((row) => row.lastRunAt)).toEqual([null, null]);
    held.person.now = STARTED;
    const given = await run(held);
    expect(given.statusCode, given.body).toBe(200);
    expect(held.context.executor.calls).not.toEqual([]);
    await held.context.app.close();
  });

  it('is refused as signed out and reads nothing, when the person was signed out or disabled', async () => {
    const held = await started();
    held.person.now = undefined;
    const refused = await run(held);
    expect([refused.statusCode, codeOf(refused)]).toEqual([401, 'UNAUTHENTICATED']);
    expect(held.context.executor.calls).toEqual([]);
    expect(held.context.store.patternRows.map((row) => row.lastRunAt)).toEqual([null, null]);
    await held.context.app.close();
  });

  it('is not there, with one denied event and nothing read, when the source was lost', async () => {
    const held = await started();
    held.person.now = WITHDRAWN;
    const refused = await run(held);
    expect([refused.statusCode, codeOf(refused)]).toEqual([404, 'NOT_FOUND']);
    expect(held.context.executor.calls).toEqual([]);
    expect([...held.context.audit.events, ...held.reads.events].filter((event) => event.result === 'denied')).toHaveLength(1);
    await held.context.app.close();
  });
});
