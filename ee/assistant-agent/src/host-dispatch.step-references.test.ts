import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { stepReferences, type HostTool, type StepReferences } from './host-dispatch.js';
import { SOURCE, hostRig, node, reading } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const key = (id: string): string => JSON.stringify(['node', SOURCE, 'Item', id]);

function referringTool(seen: (StepReferences | undefined)[], silent: boolean, translate?: (name: string) => string | undefined): HostTool {
  return {
    kind: 'analysis',
    references: { argument: 'keys', ...(silent ? { silent: true } : {}), ...(translate === undefined ? {} : { translate }) },
    implementation: {
      descriptor: { name: 'refer', version: '1.0.0', kind: 'analysis', costClass: 'low', inputSchema: { type: 'object', properties: { keys: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 100 } }, required: ['keys'], additionalProperties: false }, outputSchema: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'], additionalProperties: false } },
      description: 'Counts the keys that resolved.',
      schema: z.strictObject({ keys: z.array(z.string().min(1)).max(100) }),
      run: async (args) => {
        seen.push(stepReferences());
        return { status: 'ok', output: { count: Array.isArray(args.keys) ? args.keys.length : 0 }, citations: [{ kind: 'element', ref: { sourceId: SOURCE, entityType: 'Item', stableId: 'a-1' } }] };
      },
    },
  };
}

describe('the references a step resolved, for the tool of that step', () => {
  it('hands the tool the keys it was asked about and what the gate returned for each that resolved, and nothing outside a step', async () => {
    const seen: (StepReferences | undefined)[] = [];
    const { dispatch } = hostRig({ reading: () => reading([node('a-1')]) });
    dispatch.addTool(referringTool(seen, false));
    const text = await dispatch.dispatch({ callId: 'c-1', name: 'refer', args: { keys: [key('a-1'), key('gone'), key('a-1')] } }, control());
    expect(JSON.parse(text.split('\n')[0] ?? '').output).toEqual({ count: 1 });
    expect(text).toContain('Not resolved: 1');
    expect(seen[0]?.requested).toEqual([key('a-1'), key('gone')]);
    expect(seen[0]?.resolved.map((entry) => [entry.key, entry.kind, entry.node?.ref.stableId])).toEqual([[key('a-1'), 'entity', 'a-1']]);
    expect(stepReferences()).toBeUndefined();
  });

  it('leaves the notes of what did not resolve out of the text when the tool says silent', async () => {
    const seen: (StepReferences | undefined)[] = [];
    const { dispatch } = hostRig({ reading: () => reading([node('a-1')]) });
    dispatch.addTool(referringTool(seen, true));
    const text = await dispatch.dispatch({ callId: 'c-1', name: 'refer', args: { keys: [key('a-1'), key('gone')] } }, control());
    expect(text).not.toContain('Not resolved');
    expect(seen[0]?.requested).toHaveLength(2);
  });

  it('resolves a name the tool turns into a view key, and refuses a name it does not hold exactly as any other key', async () => {
    const tokens = new Map([['n1', key('a-1')]]);
    const run = async (names: string[]) => {
      const seen: (StepReferences | undefined)[] = [];
      const { dispatch } = hostRig({ reading: () => reading([node('a-1')]) });
      dispatch.addTool(referringTool(seen, true, (name) => tokens.get(name)));
      const text = await dispatch.dispatch({ callId: 'c-1', name: 'refer', args: { keys: names } }, control());
      return { text, seen };
    };
    const named = await run(['n1']);
    expect(JSON.parse(named.text.split('\n')[0] ?? '').output).toEqual({ count: 1 });
    expect(named.seen[0]?.requested).toEqual([key('a-1')]);
    // a key of another turn or of a relationship (nothing held), a stable ID and a label resolve to nothing
    for (const other of ['n7', 'e1', 'a-1', 'Item a-1']) expect((await run([other])).text, other).toContain('references-not-resolved');
    // a call that names one held name and others it does not hold: the others come back as references of their own, one for each distinct name and none empty
    const mixed = await run(['n1', 'n7', 'e1', 'n7']);
    expect(JSON.parse(mixed.text.split('\n')[0] ?? '').output).toEqual({ count: 1 });
    expect(mixed.seen[0]?.requested).toEqual([key('a-1'), JSON.stringify(['unresolved', 1]), JSON.stringify(['unresolved', 2])]);
    // with a translation, the raw view key is no name the model was given, so it is refused as well
    expect((await run([key('a-1')])).text).toContain('references-not-resolved');
  });
});
