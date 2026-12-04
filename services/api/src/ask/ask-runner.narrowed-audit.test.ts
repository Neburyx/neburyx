import type { AskNarrowedSearchInput } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { RequestCancelled } from '../errors.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { NEEDLE, PACK_A, PACK_B, narrowingRig, type NarrowingNames } from '../testing/narrowing-rig.js';

describe.each([['the first pack', PACK_A], ['a second pack with other names', PACK_B]])('the audit of a narrowed search, on %s', (_pack, names) => {
  const inputOf = (narrow: AskNarrowedSearchInput['narrow']): AskNarrowedSearchInput => ({ params: { entityTypes: [names.type, names.otherType], text: NEEDLE }, narrow });
  const directOf = (rigged: ReturnType<typeof narrowingRig>, narrow: AskNarrowedSearchInput['narrow']) =>
    rigged.searching.search({ traceId: 'trace-1', principal: LOCAL_PRINCIPAL, sourceId: 'demo', mask: false, text: NEEDLE, entityTypes: [names.type, names.otherType], matchModes: [narrow.group], narrowed: true, ...(narrow.property === undefined ? {} : { property: narrow.property }) });

  it.each([
    ['exact', (n: NarrowingNames) => ({ group: 'exact' as const, property: n.property })],
    ['related', (n: NarrowingNames) => ({ group: 'related' as const, property: n.reference })],
    ['a group alone', () => ({ group: 'exact' as const })],
  ])('is the event the service writes for the same search, for %s, and holds no value', async (_name, narrowOf) => {
    const narrow = narrowOf(names);
    const viaRunner = narrowingRig(names);
    await viaRunner.runnerOf().searchNarrowed(inputOf(narrow));
    const direct = narrowingRig(names);
    await directOf(direct, narrow);
    expect(viaRunner.events.length).toBeGreaterThan(0);
    expect(viaRunner.events).toEqual(direct.events);
    expect(viaRunner.events.map((event) => [event.action, event.sourceId, event.result])).toEqual(viaRunner.events.map((event) => [event.action, 'demo', 'success']));
    expect(JSON.stringify(viaRunner.events)).not.toContain(NEEDLE);
  });

  it('is refused with AUDIT_UNAVAILABLE, and returns no page, when the audit record cannot be written', async () => {
    const rigged = narrowingRig(names);
    rigged.store.down = true;
    const run = await rigged.runnerOf().searchNarrowed(inputOf({ group: 'exact', property: names.property }));
    expect(run).toEqual({ status: 'refused', refusal: { code: 'AUDIT_UNAVAILABLE' } });
  });

  it('ends with the request signal while the read is in flight, and returns no page', async () => {
    const rigged = narrowingRig(names);
    const controller = new AbortController();
    const execute = rigged.executor.execute.bind(rigged.executor);
    let started: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => (started = resolve));
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    rigged.executor.execute = async (call) => {
      if (call.templateId === 'schema-indexes') return execute(call);
      started();
      await held;
      return call.signal?.aborted === true ? { status: 'cancelled' } : execute(call);
    };
    const pending = rigged.runnerOf(LOCAL_PRINCIPAL, {}, controller.signal).searchNarrowed(inputOf({ group: 'exact', property: names.property }));
    const ended = expect(pending).rejects.toBeInstanceOf(RequestCancelled);
    await reading;
    controller.abort(new Error('stopped by the caller'));
    release();
    await ended;
  });
});
