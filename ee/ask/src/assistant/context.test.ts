import { afterAll, describe, expect, it } from 'vitest';
import { shownRefs } from '../shown-refs.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { BODY, nodeOf, rig } from '../testing/assistant-rig.js';
import { buildContext, withView } from './context.js';
import { createMemoryAssistantThreadStore, type AssistantContextTurn } from './thread-store.js';

afterAll(removeAskFolders);

const turn = (over: Partial<AssistantContextTurn>): AssistantContextTurn => ({ route: 'ask', outcome: 'answered', intent: 'shared', entities: [], citationRefs: [], masked: false, ...over });
const read = () => Promise.resolve({ nodes: [], edges: [], unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 });

describe('the context of the router', () => {
  it('shows a turn that waited for a confirmation as waiting, with nothing read for it and no element it ran for', async () => {
    const context = await buildContext({ turns: [turn({ outcome: 'waiting', entities: [{ role: 'id', ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } }] })], sourceId: 'demo', read });
    expect(context?.text).toContain("ask \"shared\"; waiting for the analyst's confirmation, nothing was read for it");
    expect(context?.text).not.toContain('answered');
    expect(context?.text).not.toContain('ran for');
  });

  it('marks a title the gate cut, so the router never reads it as a whole title', async () => {
    const ref = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
    const cutRead = () => Promise.resolve({ nodes: [{ ref, display: { title: 'Ana Si', type: 'widget', truncated: { limit: 6 } }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } }], edges: [], unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 });
    const context = await buildContext({ turns: [turn({ entities: [{ role: 'id', ref }] })], sourceId: 'demo', read: cutRead });
    expect(context?.text).toContain('"Ana Si" (cut at 6 bytes)');
    expect(context?.shown.get('c1')).toEqual({ title: 'Ana Si', type: 'widget' });
  });

  it('writes the limit of a cut title with its thousands separator', async () => {
    const ref = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
    const cutRead = () => Promise.resolve({ nodes: [{ ref, display: { title: 'Ana Si', type: 'widget', truncated: { limit: 16384 } }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } }], edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'coverage' }, uncounted: 0 });
    const context = await buildContext({ turns: [turn({ entities: [{ role: 'id', ref }] })], sourceId: 'demo', read: cutRead });
    expect(context?.text).toContain('"Ana Si" (cut at 16,384 bytes)');
  });
});

describe('the view the router is given for a person a type is hidden from', () => {
  const ref = (entityType: string, stableId: string) => ({ sourceId: 'demo', entityType, stableId });
  const hidden = { entityTypes: ['sprocket'], relationshipTypes: ['TURNS'], names: ['sprocket', 'TURNS'], shown: { entityTypes: ['widget'], relationshipTypes: ['JOINS'], derivedRules: ['shown-rule'] } };
  const link = (type: string, from: string, to: string, id: string) => ({ sourceId: 'demo', type, from, to, stableId: id });
  const view = {
    entities: [ref('widget', 'W-1'), ref('sprocket', 'S-1')],
    edges: [link('JOINS', 'widget', 'widget', 'J-1'), link('JOINS', 'widget', 'sprocket', 'J-2'), link('TURNS', 'widget', 'widget', 'T-1')],
    aggregates: [{ sourceId: 'demo', aggregate: { type: 'TURNS', from: ref('widget', 'W-1'), to: ref('widget', 'W-2') } }, { sourceId: 'demo', aggregate: { type: 'JOINS', from: ref('widget', 'W-1'), to: ref('sprocket', 'S-2') } }],
    derived: [{ sourceId: 'demo', derived: { ruleId: 'hidden-rule', from: ref('widget', 'W-1'), to: ref('widget', 'W-2') } }, { sourceId: 'demo', derived: { ruleId: 'shown-rule', from: ref('widget', 'W-1'), to: ref('widget', 'W-3') } }],
  };

  it('writes no key that names a hidden type, in an entity or a relationship of any kind, and keeps the rest', () => {
    const routed = withView(undefined, shownRefs(view, hidden), 'demo');
    expect(routed.viewText).not.toMatch(/sprocket|TURNS|S-1|S-2|J-2|T-1|hidden-rule/u);
    for (const kept of ['W-1', 'J-1', 'shown-rule']) expect(routed.viewText).toContain(kept);
    expect([...routed.keys.values()]).toEqual([ref('widget', 'W-1')]);
  });

  it('canary: writes every one of them when nothing is hidden', () => {
    const text = withView(undefined, view, 'demo').viewText;
    for (const written of ['sprocket', 'TURNS', 'S-1', 'S-2', 'J-2', 'T-1', 'hidden-rule']) expect(text).toContain(written);
  });
});

describe('the view the router is given, with the thread\'s anchor', () => {
  const refOf = (entityType: string, stableId: string, sourceId = 'demo') => ({ sourceId, entityType, stableId });
  const empty = { entities: [], edges: [], aggregates: [], derived: [] };
  const viewOf = (...entities: ReturnType<typeof refOf>[]) => ({ ...empty, entities });
  const ANCHOR = refOf('widget', 'W-1');
  const OTHER = refOf('widget', 'W-2');
  const lines = (text: string | undefined): string[] => (text ?? '').split('\n').slice(1);

  it('adds nothing for an anchor that is not in the view or is of another source', () => {
    const view = viewOf(OTHER);
    const plain = withView(undefined, view, 'demo');
    for (const anchor of [ANCHOR, refOf('widget', 'W-2', 'other')]) {
      const marked = withView(undefined, view, 'demo', undefined, anchor);
      expect(marked.viewText).toBe(plain.viewText);
      expect([...marked.keys]).toEqual([...plain.keys]);
      expect([...marked.shown]).toEqual([...plain.shown]);
      expect([...(marked.fromView ?? [])]).toEqual([...(plain.fromView ?? [])]);
    }
  });

  it('is the view as before when no anchor is given', () => {
    expect(lines(withView(undefined, viewOf(ANCHOR, OTHER), 'demo').viewText)).toEqual(['c1 | "widget" | "W-1"', 'c2 | "widget" | "W-2"']);
  });

  it('ends the line of the anchor in the mark and changes nothing else of it', () => {
    const marked = withView(undefined, viewOf(ANCHOR, OTHER), 'demo', undefined, ANCHOR);
    expect(lines(marked.viewText)).toEqual(['c1 | "widget" | "W-1" (anchor)', 'c2 | "widget" | "W-2"']);
    expect(marked.keys.get('c1')).toEqual(ANCHOR);
  });

  it('keeps the note of an element the earlier turns hold and puts the mark after it', async () => {
    const readNodes = () => Promise.resolve({ nodes: [{ ref: ANCHOR, display: { title: 'Widget one', type: 'Widget' } }], edges: [], unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 }) as unknown as ReturnType<typeof read>;
    const context = await buildContext({ turns: [turn({ entities: [{ role: 'id', ref: ANCHOR }], citationRefs: [ANCHOR] })], sourceId: 'demo', read: readNodes });
    const marked = withView(context, viewOf(ANCHOR), 'demo', undefined, ANCHOR);
    expect(lines(marked.viewText)).toEqual([expect.stringMatching(/^c1 \| "widget" \| "W-1" \(also in the earlier turns\) \(anchor\)$/)]);
    expect(marked.keys.get('c1')).toEqual(ANCHOR);
  });

  it('puts the selected mark before the anchor mark on one line, and one mark each on two lines', () => {
    const both = withView(undefined, viewOf(ANCHOR), 'demo', { ...empty, entities: [ANCHOR] }, ANCHOR);
    expect(lines(both.viewText)).toEqual(['c1 | "widget" | "W-1" (selected) (anchor)']);
    const apart = withView(undefined, viewOf(ANCHOR, OTHER), 'demo', { ...empty, entities: [OTHER] }, ANCHOR);
    expect(lines(apart.viewText)).toEqual(['c1 | "widget" | "W-1" (anchor)', 'c2 | "widget" | "W-2" (selected)']);
  });

  it('never marks a relationship', () => {
    const edge = { sourceId: 'demo', type: 'link_a', from: 'W-1', to: 'W-2', stableId: 'E-1' };
    const aggregate = { sourceId: 'demo', aggregate: { type: 'link_a', from: ANCHOR, to: OTHER } };
    const derived = { sourceId: 'demo', derived: { ruleId: 'rule_a', from: ANCHOR, to: OTHER } };
    const view = { entities: [ANCHOR], edges: [edge], aggregates: [aggregate], derived: [derived] } as unknown as Parameters<typeof withView>[1];
    const marked = lines(withView(undefined, view, 'demo', undefined, ANCHOR).viewText);
    expect(marked.filter((line) => line.endsWith('(anchor)'))).toEqual(['c1 | "widget" | "W-1" (anchor)']);
    expect(marked.filter((line) => line.includes('relationship')).every((line) => !line.includes('(anchor)'))).toBe(true);
  });

  it('uses one mark for every source and adds no title, type name or id to a line', () => {
    const asked = [refOf('widget', 'W-1', 'demo'), refOf('holder', 'H-9', 'other')];
    for (const ref of asked) {
      const text = withView(undefined, viewOf(ref), ref.sourceId, undefined, ref).viewText ?? '';
      expect(lines(text)).toEqual([`c1 | ${JSON.stringify(ref.entityType)} | ${JSON.stringify(ref.stableId)} (anchor)`]);
    }
  });
});

describe('the router\'s context of a turn made under other access', () => {
  const ref = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
  const PERSON = '0192f000-0000-7000-8000-000000000001';
  const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';

  it.each([
    ['under the same access', 'investigator.g1.s0.m0', false, true],
    ['under other access', 'investigator.g1.s1.m0', false, false],
    ['on a source since re-pointed', 'investigator.g1.s0.m0', true, false],
  ])('holds the turn made %s only where a read would draw it: a recording model is given nothing else of it', async (_, now, sourceChanged, drawn) => {
    const threads = createMemoryAssistantThreadStore();
    await threads.append({ id: crypto.randomUUID(), investigationId: INVESTIGATION, userId: PERSON, at: new Date('2026-11-18T10:00:00Z'), route: 'ask', outcome: 'answered', intent: 'shared', questionHash: 'a'.repeat(64), entities: [{ role: 'id', ref }], citationRefs: [ref], steps: 1, question: 'Who holds the item?', maskOn: false, policyVersion: 'investigator.g1.s0.m0' }, 0);
    const r = await rig({ threadStore: threads, readNodes: () => [nodeOf('W-1', 'Live title')] });
    await r.route.handler(r.request({ ...BODY, investigationId: INVESTIGATION }, { principalId: PERSON, policyVersion: () => Promise.resolve(now), checkStored: async (_scope, copies) => ({ restricted: false, sourceChanged, copies: copies.map(() => (sourceChanged ? 'unchecked' as const : 'checked' as const)) }) }));
    const sent = r.fixture.calls[0]?.values ?? '';
    for (const part of ['ask "shared"', 'ran for id = c1', 'Live title']) expect(sent.includes(part), part).toBe(drawn);
  });
});
