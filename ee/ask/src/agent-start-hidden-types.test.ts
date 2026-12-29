import type { ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createAgentRunStartRoute } from './agent-run/start.js';
import { keysInView } from './compose-agent.js';

const node = (entityType: string, id: string): string => JSON.stringify(['node', 'demo', entityType, id]);
const HIDDEN = { entityTypes: ['sprocket'], relationshipTypes: [], names: ['sprocket'], shown: { entityTypes: ['widget'], relationshipTypes: [], derivedRules: [] } };

/** A start over the selection by a person the sprocket is hidden from, or nobody: what the plan was made over, and how often a run was started. */
async function start(selection: readonly string[], hidden: typeof HIDDEN | (() => never) | undefined, scope: { readonly code: 'NOT_AVAILABLE' | 'INVESTIGATION_CLOSED' } | undefined = undefined) {
  const unplanned: ('refused' | 'failed' | undefined)[] = [];
  let thrown: unknown;
  const planned: (readonly string[])[] = [];
  let started = 0;
  const route = createAgentRunStartRoute({
    descriptor: {} as never,
    keysInView,
    durable: () => undefined,
    cancel: () => Promise.resolve(undefined as never),
    refuseUnplanned: (_request, _investigationId, notHad) => (unplanned.push(notHad), Promise.resolve(scope === undefined ? undefined : { ok: false, ...scope })),
    planOf: (keys) => (planned.push(keys), { plan: (() => Promise.resolve('finished')) as never, patterns: 0, patternListVersion: 'none' }) as never,
    start: () => (started += 1, Promise.resolve({ ok: true, runId: '0192f000-0000-7000-8000-000000000002' } as never)),
  });
  const request = {
    body: { sourceId: 'demo', selection },
    investigation: { id: '0192f000-0000-7000-8000-000000000001', sourceId: 'demo' },
    signal: new AbortController().signal,
    hiddenTypes: typeof hidden === 'function' ? hidden : () => hidden,
  } as unknown as ExtensionRequest;
  const refused = await route.handler(request).then(() => undefined, (error: unknown) => {
    const { code, reason } = error as { readonly code?: string; readonly reason?: string };
    // what is no refusal of the route's own is passed on as it came
    if (code === undefined) thrown = error;
    return `${code ?? ''} ${reason ?? ''}`.trim();
  });
  return { planned, started, refused, unplanned, thrown };
}

describe('the start of a run by a person a type is hidden from', () => {
  const selection = [node('widget', 'W-1'), node('sprocket', 'S-1')];

  it('plans over the selected elements that are in view for the person, and over every one when nothing is hidden', async () => {
    expect((await start(selection, HIDDEN)).planned).toEqual([[node('widget', 'W-1')]]);
    expect((await start(selection, undefined)).planned).toEqual([selection]);
  });

  it('refuses a selection of hidden elements alone, and starts nothing', async () => {
    expect(await start([node('sprocket', 'S-1')], HIDDEN)).toEqual({ planned: [], started: 0, refused: 'INVALID_REQUEST view-keys', unplanned: [undefined], thrown: undefined });
  });

  it('answers as the start would where the scope of the run refuses it, before the keys are blamed', async () => {
    expect(await start([node('sprocket', 'S-1')], HIDDEN, { code: 'NOT_AVAILABLE' })).toMatchObject({ started: 0, refused: 'SOURCE_UNAVAILABLE run-source-unavailable' });
    expect(await start([node('sprocket', 'S-1')], HIDDEN, { code: 'INVESTIGATION_CLOSED' })).toMatchObject({ started: 0, refused: 'CONFLICT investigation-read-only' });
  });

  it('says the source cannot be reached where no type of it is in view, and says so to the lifecycle', async () => {
    const none = { ...HIDDEN, shown: { ...HIDDEN.shown, entityTypes: [] } };
    expect(await start([node('sprocket', 'S-1')], none)).toMatchObject({ started: 0, refused: 'SOURCE_UNAVAILABLE unreachable', unplanned: ['refused'] });
  });

  it.each(['unread', 'unrecorded'])('asks about the start before passing on rules that are %s, so a person without the source is not told of them', async (rulesFailure) => {
    const failure = Object.assign(new Error('the rules'), { rulesFailure });
    const failing = () => {
      throw failure;
    };
    expect(await start([node('sprocket', 'S-1')], failing)).toMatchObject({ started: 0, thrown: failure, unplanned: ['failed'] });
    expect(await start([node('sprocket', 'S-1')], failing, { code: 'NOT_AVAILABLE' })).toMatchObject({ started: 0, refused: 'SOURCE_UNAVAILABLE run-source-unavailable', thrown: undefined });
  });
});
