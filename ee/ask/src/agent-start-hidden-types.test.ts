import type { ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createAgentRunStartRoute } from './agent-run/start.js';
import { keysInView } from './compose-agent.js';

const node = (entityType: string, id: string): string => JSON.stringify(['node', 'demo', entityType, id]);
const HIDDEN = { entityTypes: ['sprocket'], relationshipTypes: [], names: ['sprocket'], shown: { entityTypes: ['widget'], relationshipTypes: [], derivedRules: [] } };

/** A start over the selection by a person the sprocket is hidden from, or nobody: what the plan was made over, and how often a run was started. */
async function start(selection: readonly string[], hidden: typeof HIDDEN | undefined, sourceReadable: () => Promise<boolean> = () => Promise.resolve(true)) {
  const planned: (readonly string[])[] = [];
  let started = 0;
  const route = createAgentRunStartRoute({
    descriptor: {} as never,
    keysInView,
    durable: () => undefined,
    cancel: () => Promise.resolve(undefined as never),
    planOf: (keys) => (planned.push(keys), { plan: (() => Promise.resolve('finished')) as never, patterns: 0, patternListVersion: 'none' }) as never,
    start: () => (started += 1, Promise.resolve({ ok: true, runId: '0192f000-0000-7000-8000-000000000002' } as never)),
  });
  const request = {
    body: { sourceId: 'demo', selection },
    investigation: { id: '0192f000-0000-7000-8000-000000000001', sourceId: 'demo' },
    signal: new AbortController().signal,
    hiddenTypes: () => hidden,
    sourceReadable,
  } as unknown as ExtensionRequest;
  const refused = await route.handler(request).then(() => undefined, (error: unknown) => {
    const { code, reason } = error as { readonly code?: string; readonly reason?: string };
    return `${code ?? ''} ${reason ?? ''}`.trim();
  });
  return { planned, started, refused };
}

describe('the start of a run by a person a type is hidden from', () => {
  const selection = [node('widget', 'W-1'), node('sprocket', 'S-1')];

  it('plans over the selected elements that are in view for the person, and over every one when nothing is hidden', async () => {
    expect((await start(selection, HIDDEN)).planned).toEqual([[node('widget', 'W-1')]]);
    expect((await start(selection, undefined)).planned).toEqual([selection]);
  });

  it('refuses a selection of hidden elements alone, and starts nothing', async () => {
    expect(await start([node('sprocket', 'S-1')], HIDDEN)).toEqual({ planned: [], started: 0, refused: 'INVALID_REQUEST view-keys' });
  });

  it('answers that the source is unavailable where the person may no longer read it, and lets through what the check of it refuses with', async () => {
    expect(await start([node('sprocket', 'S-1')], HIDDEN, () => Promise.resolve(false))).toEqual({ planned: [], started: 0, refused: 'SOURCE_UNAVAILABLE run-source-unavailable' });
    const refusal = () => Promise.reject(Object.assign(new Error('refused by the rules'), { code: 'SOURCE_UNAVAILABLE' }));
    expect(await start([node('sprocket', 'S-1')], HIDDEN, refusal)).toEqual({ planned: [], started: 0, refused: 'SOURCE_UNAVAILABLE' });
  });
});
