import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { stepReferences, type HostTool, type StepReferences } from './host-dispatch.js';
import { SOURCE, hostRig, node, reading } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const key = (id: string): string => JSON.stringify(['node', SOURCE, 'Item', id]);

function referringTool(seen: (StepReferences | undefined)[], silent: boolean): HostTool {
  return {
    kind: 'analysis',
    references: { argument: 'keys', ...(silent ? { silent: true } : {}) },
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
});
