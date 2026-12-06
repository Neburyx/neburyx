import type { AskRun } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { findPathsOperation, findPathsTool } from './starter-find-paths.js';
import { withSourceInEnds, type TurnElement } from './starter-ends.js';
import { SOURCE, hostRig } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const TYPES = ['LINKED', 'TOUCHED'];
const refused = (): AskRun => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) as unknown as AskRun;

const entity = (entityType: string, stableId: string): TurnElement => ({ kind: 'entity', ref: { entityType, stableId } });

/** The turn's one table, held by a getter the way the host holds it: a test may swap what it returns between two calls of one reply. */
function table(initial: Record<string, TurnElement>) {
  let held = new Map(Object.entries(initial));
  return { tokens: () => held as ReadonlyMap<string, TurnElement>, swap: (next: Record<string, TurnElement>) => (held = new Map(Object.entries(next))) };
}

function rig(tokens?: () => ReadonlyMap<string, TurnElement>) {
  const starter = findPathsTool({ sourceId: SOURCE, relationshipTypes: TYPES, limits: { maxHops: 4, maxPaths: 25 }, record: () => 'c1', ...(tokens === undefined ? {} : { tokens }) });
  const made = hostRig({ run: refused }, { operations: [findPathsOperation(TYPES)], bindings: { find_paths: { operation: 'find_paths_between' } } }, 'ok', starter);
  const send = async (args: Record<string, unknown>) => JSON.parse((await made.dispatch.dispatch({ callId: 'c', name: 'find_paths', args }, control())).split('\n')[0] ?? '') as { status: string; code?: string };
  return { ...made, send };
}

const readEnds = (input: unknown) => JSON.stringify(input);

describe('find_paths with the turn tokens', () => {
  it('reads the element the model saw for a token of this turn', async () => {
    const { send, calls } = rig(table({ n3: entity('T', 'a-1'), n4: entity('T', 'a-2') }).tokens);
    await send({ from: 'n3', to: 'n4' });
    expect(calls.runs).toHaveLength(1);
    const read = readEnds(calls.runs[0]);
    expect(read).toContain('a-1');
    expect(read).toContain('a-2');
    expect(read).not.toContain('unknown-token');
  });

  it('still takes an entity type and a stable ID next to a token', async () => {
    const { send, calls } = rig(table({ n3: entity('T', 'a-1') }).tokens);
    await send({ from: 'n3', to: { entityType: 'T', stableId: 'a-2' } });
    expect(calls.runs).toHaveLength(1);
  });

  it('answers a key of another turn, a relationship key and a raw ID in the words of a missing element: the end goes on as a type no mapping holds', async () => {
    const held = table({ n3: entity('T', 'a-1'), n4: { kind: 'relationship', ref: { entityType: 'T', stableId: 'r-1' } } });
    const answers = [];
    for (const to of ['n9', 'n4', 'a-2']) {
      const { send, calls } = rig(held.tokens);
      answers.push(await send({ from: 'n3', to }));
      expect(readEnds(calls.runs[0])).toContain('unknown-token');
      expect(readEnds(calls.runs[0])).not.toContain('r-1');
    }
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
  });

  it('reads one table only: a read, then a call of one reply, names the elements of the table the model was shown', async () => {
    const held = table({ n1: entity('T', 'a-1'), n2: entity('T', 'a-2') });
    const { send, calls } = rig(held.tokens);
    await send({ from: 'n1', to: 'n2' });
    // the host renumbers its keys after a read; the call of the same reply is checked against the table of the request
    held.swap({ n1: entity('T', 'zz-9'), n2: entity('T', 'zz-8') });
    await send({ from: 'n1', to: 'n2' });
    expect(readEnds(calls.runs[0])).toContain('a-1');
    expect(readEnds(calls.runs[1])).toContain('zz-9');
  });

  it('resolves tokens in the key of a wait the same way as in the call', () => {
    const held = table({ n1: entity('T', 'a-1') });
    expect(withSourceInEnds({ from: 'n1', to: { entityType: 'T', stableId: 'a-2' } }, SOURCE, ['from', 'to'], held.tokens)).toEqual({
      from: { entityType: 'T', stableId: 'a-1', sourceId: SOURCE },
      to: { entityType: 'T', stableId: 'a-2', sourceId: SOURCE },
    });
  });

  it('offers the schema and the description it did before when no table is given: a string end is refused', async () => {
    const { send, calls, dispatch } = rig();
    expect((await send({ from: 'n1', to: 'n2' })).status).toBe('failed');
    expect(calls.runs).toHaveLength(0);
    const offered = JSON.stringify(dispatch.offers().find((offer) => offer.name === 'find_paths'));
    expect(offered).not.toContain('n3');
  });
});
