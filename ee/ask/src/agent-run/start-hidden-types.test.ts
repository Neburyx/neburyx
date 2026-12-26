import type { ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createAgentRunStartRoute } from './start.js';

const node = (entityType: string, id: string): string => JSON.stringify(['node', 'demo', entityType, id]);
const HIDDEN = { entityTypes: ['sprocket'], relationshipTypes: [], names: ['sprocket'], shown: { entityTypes: ['widget'], relationshipTypes: [], derivedRules: [] } };

/** A start over the selection by a person the sprocket is hidden from, or nobody: what the plan was made over, and how often a run was started. */
async function start(selection: readonly string[], hidden: typeof HIDDEN | undefined) {
  const planned: (readonly string[])[] = [];
  let started = 0;
  const route = createAgentRunStartRoute({
    descriptor: {} as never,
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
  } as unknown as ExtensionRequest;
  const refused = await route.handler(request).then(() => undefined, (error: unknown) => (error as { readonly code?: string }).code);
  return { planned, started, refused };
}

describe('the start of a run by a person a type is hidden from', () => {
  const selection = [node('widget', 'W-1'), node('sprocket', 'S-1')];

  it('plans over the selected elements the person\'s view holds, and over every one when nothing is hidden', async () => {
    expect((await start(selection, HIDDEN)).planned).toEqual([[node('widget', 'W-1')]]);
    expect((await start(selection, undefined)).planned).toEqual([selection]);
  });

  it('refuses a selection of hidden elements alone as it refuses an empty one, and starts nothing', async () => {
    expect(await start([node('sprocket', 'S-1')], HIDDEN)).toEqual({ planned: [], started: 0, refused: 'INVALID_REQUEST' });
  });
});
