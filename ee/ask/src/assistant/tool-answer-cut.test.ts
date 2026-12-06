import { ASSISTANT_NOT_ANSWERED_SENTENCE, ASSISTANT_READ_FINDING_MAX, askRunResultSchema, type AskRunResult, sentencesOfBlocks, type AssistantBlocks } from '@neburyx/contracts';
import { findingCitationOf } from './tool-answer.js';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { answerOf, derivedRuleResult, expandResult, fileQueryResult, lowerBoundResult, nodeOf, ok, okResult, rig, routeAsk, unknownCountResult, zeroResult, type Rig } from '../testing/assistant-rig.js';
import { assistantTurnAnswerSchema } from '@neburyx/contracts';
import { assembleText } from '../case-summary/assemble.js';
import { checkedTextOf } from '../case-summary/judge.js';
import { judgeSentences } from '@neburyx-kit/grounded-answers';
import { listedElements } from '../summary/index.js';
import { anchorItem } from '../summary/shared.js';
import { combineOutcomes } from './answer-blocks.js';
import { answerBasisOf, assembleResults, citationTitleOf, outcomeOfDraft } from './tool-answer.js';
import { TURN_CLOSED_ACTION } from './turn-audit.js';
import type { FixtureReply } from '../../../ai-runtime/src/testing/fixture.js';

afterAll(removeAskFolders);

const SHARED = routeAsk('shared', { id: 'A-1' });
const TOOL = ok(JSON.stringify({ tool: 'byId', values: { id: 'A-2' } }));
const DONE = ok('{"done":true}');
const sentences = (...list: { text: string; cites: string[] }[]) => ok(JSON.stringify({ sentences: list }));
const sequence = (...replies: FixtureReply[]) => {
  let next = 0;
  return () => replies[Math.min(next++, replies.length - 1)] ?? DONE;
};
const turn = (r: Rig) => (r.events.find((event) => event.action === TURN_CLOSED_ACTION)?.detail as { turn: Record<string, unknown> }).turn;
const setup = (answer: FixtureReply | (() => FixtureReply), extra: Parameters<typeof rig>[0] = {}) => rig({ reply: SHARED, step: sequence(TOOL, DONE), answer, run: () => ({ status: 'ok', result: okResult() }), ...extra });

describe('the flag of a citation whose title the gate cut', () => {
  const anchorType = nodeOf('A-1').display.type;
  const cutNode = (stableId: string, title: string, limit: number) => ({ ...nodeOf(stableId, title), display: { title, type: anchorType, truncated: { limit } } });
  const withNodes = (nodes: readonly object[], edges: readonly object[] = []) => {
    const base = expandResult();
    return askRunResultSchema.parse({ ...base, result: { ...base.result, nodes, edges: edges.length === 0 ? [] : edges } });
  };
  const run = (result: AskRunResult) => ({ run: () => ({ status: 'ok' as const, result }) });
  const citationsOf = async (result: AskRunResult, cites: string[]) => {
    const r = await setup(sentences({ text: 'An element is listed.', cites }), run(result));
    const answer = await answerOf(r.route.handler(r.request()));
    return answer.status === 'answered' && 'citations' in answer ? answer.citations : [];
  };

  it('carries the title as the cut start and one ellipsis, with the gate\'s limit, and none on a title that was whole', async () => {
    const citations = await citationsOf(withNodes([cutNode('A-1', 'Ana Si', 6), nodeOf('A-2')]), ['r1', 'r2']);
    expect(citations).toEqual([
      expect.objectContaining({ key: 'r1', title: 'Ana Si…', titleCut: { limitBytes: 6 } }),
      expect.objectContaining({ key: 'r2', title: nodeOf('A-2').display.title }),
    ]);
    expect(citations[1]).not.toHaveProperty('titleCut');
  });

  it('stores no titleCut and writes no cut marker for a masked title, which the gate gives no cut fact', async () => {
    const masked = { ...nodeOf('A-1', 'A••• B•••'), display: { title: 'A••• B•••', type: anchorType } };
    const result = withNodes([masked]);
    const citations = await citationsOf(result, ['r1']);
    expect(citations).toEqual([expect.objectContaining({ key: 'r1', title: 'A••• B•••' })]);
    expect(citations[0]).not.toHaveProperty('titleCut');
    const { assembled } = assembleResults([{ tool: 'shared', result }]);
    expect(assembled.lines.get('r1')).not.toContain('cut at');
    expect(assembled.lines.get('r1')).not.toContain('…');
    expect(assembled.cutFacts?.has('r1') ?? false).toBe(false);
  });

  it('keeps the raw cut start in the line the model reads, with the gate\'s marker, and no ellipsis', () => {
    const { assembled } = assembleResults([{ tool: 'shared', result: withNodes([cutNode('A-1', 'Ana Si', 6)]) }]);
    expect(assembled.lines.get('r1')).toContain('Ana Si (cut at 6 bytes)');
    expect(assembled.lines.get('r1')).not.toContain('…');
    expect(assembled.cutFacts?.get('r1')).toMatchObject({ title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 } });
  });

  it('keeps the raw cut start with the marker in the evidence and shows the ellipsis in the citation, in one case, when two reads list the same element', async () => {
    const result = withNodes([cutNode('A-1', 'Ana Si', 6)]);
    const { assembled } = assembleResults([{ tool: 'shared', result }, { tool: 'again', result }]);
    expect([...assembled.keys.keys()]).toEqual(['r1']);
    expect(assembled.lines.get('r1')).toContain('Ana Si (cut at 6 bytes)');
    expect(assembled.sentValues?.get('r1')?.[0]).toMatchObject({ text: 'Ana Si', truncated: { limit: 6 } });
    const r = await setup(sentences({ text: 'An element is listed.', cites: ['r1'] }), { ...run(result), step: sequence(TOOL, TOOL, DONE) });
    const answer = await answerOf(r.route.handler(r.request()));
    const citations = answer.status === 'answered' && 'citations' in answer ? answer.citations : [];
    expect(citations.filter((citation) => citation.key === 'r1')).toEqual([expect.objectContaining({ title: 'Ana Si…', titleCut: { limitBytes: 6 } })]);
  });

  it('keeps the view\'s key for an element the view holds, with the facts the view recorded from its own reading, and none for a whole one', () => {
    const reading = (nodes: object[]) => ({ nodes, edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'coverage' }, uncounted: 0 }) as never;
    const viewed = assembleText(reading([cutNode('A-1', 'Ana Si', 6), nodeOf('A-2')]));
    const { assembled } = assembleResults([{ tool: 'shared', result: withNodes([cutNode('A-1', 'Ana Si', 6), nodeOf('A-2')]) }], viewed);
    expect([...assembled.keys.keys()]).toEqual(['n1', 'n2']);
    expect(assembled.cutFacts?.get('n1')).toMatchObject({ title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 } });
    expect(assembled.cutFacts?.has('n2')).toBe(false);
  });

  it('shortens a long cut title to what a citation allows with its ellipsis, and keeps the gate\'s limit', async () => {
    const citations = await citationsOf(withNodes([cutNode('A-1', 'é'.repeat(900), 1024)]), ['r1']);
    expect(citations[0]).toMatchObject({ key: 'r1', title: `${'é'.repeat(399)}…`, titleCut: { limitBytes: 1024 } });
  });

  it.each([
    ['one end cut', [cutNode('A-1', 'Ana Si', 6), nodeOf('A-2'), nodeOf('A-3')], 'Ana Si…', { limitBytes: 6 }],
    ['both ends cut', [cutNode('A-1', 'Ana Si', 6), cutNode('A-2', 'Bo Li', 6), nodeOf('A-3')], 'Ana Si… → Bo Li…', { limitBytes: 6 }],
    ['no end cut', [nodeOf('A-1'), nodeOf('A-2'), nodeOf('A-3')], undefined, undefined],
  ])('writes each cut end of a relationship title with its ellipsis (%s)', async (_name, nodes, cutEnd, titleCut) => {
    const base = expandResult();
    const edges = base.templateId === 'expand' ? base.result.edges : [];
    const citations = await citationsOf(withNodes(nodes, edges), ['r4']);
    const edge = citations.find((citation) => citation.key === 'r4');
    if (cutEnd === undefined) {
      expect(edge).toMatchObject({ kind: 'relationship' });
      expect(edge && 'titleCut' in edge).toBe(false);
      return;
    }
    expect(edge).toMatchObject({ kind: 'relationship', titleCut });
    expect(edge && 'title' in edge ? edge.title : '').toContain(cutEnd);
  });

  it('gives no evidence of a cut when the end of a relationship is shown by its stable ID', async () => {
    const base = expandResult();
    const edges = base.templateId === 'expand' ? base.result.edges : [];
    const citations = await citationsOf(withNodes([cutNode('A-1', 'Ana Si', 6)], edges), ['r2']);
    const edge = citations.find((citation) => citation.kind === 'relationship');
    expect(edge && 'title' in edge ? edge.title : '').toContain('A-2');
    expect(edge).toMatchObject({ titleCut: { limitBytes: 6 } });
  });
});

describe('the checks and the citation of a title the gate cut', () => {
  const anchorType = nodeOf('A-1').display.type;
  const cutNode = (stableId: string, title: string, limit: number) => ({ ...nodeOf(stableId, title), display: { title, type: anchorType, truncated: { limit } } });
  const withNodes = (nodes: readonly object[], edges: readonly object[] = []) => {
    const base = expandResult();
    return askRunResultSchema.parse({ ...base, result: { ...base.result, nodes, edges } });
  };
  const run = (result: AskRunResult) => ({ run: () => ({ status: 'ok' as const, result }) });

  it('carries the label of a title that only an AI note supplies into the evidence the check reads', () => {
    const ref = nodeOf('A-1').ref;
    const written = { sentences: [{ text: 'A note.', citations: [{ kind: 'entity' as const, ref, title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 }, type: anchorType }] }], notRead: 0 };
    const { assembled } = assembleResults([{ tool: 'ai-notes', written }]);
    expect(assembled.lines.get('r1')).toBe(`r1: ${anchorType}: Ana Si`);
    expect(assembled.sentValues?.get('r1')?.[0]).toMatchObject({ text: 'Ana Si', truncated: { limit: 6 } });
    expect(checkedTextOf(assembled).cuts).toBeDefined();
  });

  it('holds the label of a cut end of a derived relationship in the line and the checked evidence beside the citation', () => {
    const end = (stableId: string, title: string, cut: boolean) => ({ ref: nodeOf(stableId).ref, title, type: anchorType, ...(cut ? { truncated: { limit: 6 } } : {}) });
    const detail = {
      ref: { sourceId: nodeOf('A-1').ref.sourceId, derived: { ruleId: 'r1', from: nodeOf('A-1').ref, to: nodeOf('A-2').ref } },
      type: 'LINKS', semantics: 'derived', rule: { id: 'r1', version: 1 }, from: end('A-1', 'Ana Si', true), to: end('A-2', 'Bo', false),
      supports: { count: { quality: 'exact', value: 0, scope: 's' }, groups: [] }, qualityFlags: [], warnings: [],
    };
    const { assembled } = assembleResults([{ tool: 'derived', result: { templateId: 'derived-edge-support', result: detail } as unknown as AskRunResult }]);
    expect(assembled.cutFacts?.get('r1')).toMatchObject({ title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 } });
    expect(assembled.lines.get('r1')).toContain('(cut at 6 bytes)');
    expect(assembled.sentValues?.get('r1')?.[0]).toMatchObject({ text: 'Ana Si', truncated: { limit: 6 } });
    expect(checkedTextOf(assembled).cuts).toBeDefined();
  });

  it('writes a whitespace-only start the gate cut as that start with the ellipsis, never as the stable ID', async () => {
    const result = withNodes([cutNode('A-1', '  ', 6)]);
    const { assembled } = assembleResults([{ tool: 'shared', result }]);
    expect(assembled.cutFacts?.get('r1')).toMatchObject({ shownTitle: '  …', titleCut: { limit: 6 } });
    expect(assembled.lines.get('r1')).not.toContain('A-1');
  });

  it('shortens a relationship title end by end from its parts: each cut end keeps its one ellipsis, source text with an arrow or an ellipsis is kept, and a long first end leaves the second its room', () => {
    const long = (c: string) => c.repeat(300);
    const parts = (from: string, fromCut: boolean, to: string, toCut: boolean) => ({ head: 'SENT: ', from: { text: from, cut: fromCut }, to: { text: to, cut: toCut } });
    const shown = (e: ReturnType<typeof parts>) => `${e.head}${e.from.text}${e.from.cut ? '…' : ''} → ${e.to.text}${e.to.cut ? '…' : ''}`;
    const both = parts(long('a'), true, long('b'), true);
    const fitted = citationTitleOf(shown(both), true, both) ?? '';
    expect(fitted.length).toBeLessThanOrEqual(400);
    const [first = '', second = ''] = fitted.split(' → ');
    expect(first.endsWith('a…') && second.endsWith('b…')).toBe(true);
    const roomy = parts(long('a'), false, 'Bo', true);
    expect((citationTitleOf(shown(roomy), true, roomy) ?? '').endsWith(' → Bo…')).toBe(true);
    // a literal arrow inside an end, and literal ellipses at the end of a cut start, are source text
    const arrow = parts(`x → ${long('y')}`, false, 'Zed…', true);
    const arrowFitted = citationTitleOf(shown(arrow), true, arrow) ?? '';
    expect(arrowFitted.startsWith('SENT: x → y')).toBe(true);
    expect(arrowFitted.endsWith(' → Zed……')).toBe(true);
    const literal = parts(`${long('a')}…`, true, 'B', false);
    expect((citationTitleOf(shown(literal), true, literal) ?? '').split(' → ')[0]?.endsWith('……')).toBe(true);
    expect(citationTitleOf(`${'😀'.repeat(250)}…`, true)?.length).toBeLessThanOrEqual(400);
  });
});

describe('the first reading of an element, in the order the reads were made', () => {
  const anchorType = nodeOf('A-1').display.type;
  const cutNode = (stableId: string, title: string) => ({ ...nodeOf(stableId, title), display: { title, type: anchorType, truncated: { limit: 6 } } });
  const base = expandResult();
  const edges = base.templateId === 'expand' ? base.result.edges : [];
  const listing = (nodes: object[], withEdges: object[] = []) => askRunResultSchema.parse({ ...base, result: { ...base.result, nodes, edges: withEdges } });

  it('holds the cut ends of an edge the view read, so a citation of that edge alone keeps them although a later read lists it again', () => {
    const nodes = [cutNode('A-1', 'Ana Si'), nodeOf('A-2'), nodeOf('A-3')];
    const viewed = assembleText({ nodes, edges, unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'coverage' }, uncounted: 0 } as never);
    const edgeKey = [...viewed.keys].find(([, element]) => element.kind === 'relationship')?.[0] ?? '';
    expect(viewed.cutFacts?.get(edgeKey)?.shownEnds?.from).toEqual({ text: 'Ana Si', cut: true });
    const { assembled } = assembleResults([{ tool: 'shared', result: listing(nodes, edges) }], viewed);
    expect(checkedTextOf(assembled).cuts?.get(edgeKey)).toEqual(['Ana Si']);
  });

  it('lets a read that comes after a note add what it projected to the same key, when the title agrees: the property stays in the line and the checked evidence', () => {
    const ref = nodeOf('A-1').ref;
    const written = { sentences: [{ text: 'A note.', citations: [{ kind: 'entity' as const, ref, title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 }, type: anchorType }] }], notRead: 0 };
    const reviewed = { key: 'status', value: 'reviewed', dataClass: 'text' as const, masked: false };
    const { assembled } = assembleResults([{ tool: 'ai-notes', written }, { tool: 'shared', result: listing([{ ...cutNode('A-1', 'Ana Si'), properties: [reviewed] }]) }]);
    expect(assembled.lines.get('r1')).toContain('reviewed');
    expect(assembled.propertyKeys?.get('r1')).toEqual(['status']);
    expect(assembled.sentValues?.get('r1')?.map((value) => value.text)).toEqual(['Ana Si', 'reviewed']);
    expect(assembled.cutFacts?.get('r1')).toMatchObject({ title: 'Ana Si', titleCut: { limit: 6 } });
    const other = assembleResults([{ tool: 'ai-notes', written }, { tool: 'shared', result: listing([{ ...nodeOf('A-1', 'Ana Silva Brown'), properties: [reviewed] }]) }]).assembled;
    expect(other.lines.get('r1')).not.toContain('reviewed');
  });

  it('keeps a note-made key open for the entity read when a derived relationship read, which holds no node and no edge, comes between them', () => {
    const ref = nodeOf('A-1').ref;
    const written = { sentences: [{ text: 'A note.', citations: [{ kind: 'entity' as const, ref, title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 }, type: anchorType }] }], notRead: 0 };
    const end = (stableId: string, title: string, cut: boolean) => ({ ref: nodeOf(stableId).ref, title, type: anchorType, ...(cut ? { truncated: { limit: 6 } } : {}) });
    const derived = { templateId: 'derived-edge-support', result: {
      ref: { sourceId: ref.sourceId, derived: { ruleId: 'r1', from: ref, to: nodeOf('A-2').ref } },
      type: 'LINKS', semantics: 'derived', rule: { id: 'r1', version: 1 }, from: end('A-1', 'Ana Si', true), to: end('A-2', 'Bo', false),
      supports: { count: { quality: 'exact', value: 0, scope: 's' }, groups: [] }, qualityFlags: [], warnings: [],
    } } as unknown as AskRunResult;
    const reviewed = { key: 'status', value: 'reviewed', dataClass: 'text' as const, masked: false };
    const { assembled } = assembleResults([{ tool: 'ai-notes', written }, { tool: 'derived', result: derived }, { tool: 'shared', result: listing([{ ...cutNode('A-1', 'Ana Si'), properties: [reviewed] }]) }]);
    expect(assembled.lines.get('r1')).toContain('reviewed');
    expect(assembled.propertyKeys?.get('r1')).toEqual(['status']);
  });

  describe('a starter read and a note on the same element', () => {
    const ref = nodeOf('A-1').ref;
    const note = { tool: 'ai-notes' as const, written: { sentences: [{ text: 'A note.', citations: [{ kind: 'entity' as const, ref, title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 }, type: anchorType }] }], notRead: 0 } };
    const prop = (key: string, value: string) => ({ key, value, dataClass: 'text' as const, masked: false });
    const starterOf = (title: string, properties: object[]) => ({
      tool: 'get_elements' as const,
      starter: { kind: 'elements' as const, listed: listedElements(listing([{ ...cutNode('A-1', title), properties }])) ?? new Map(), notRead: [], partial: false, unlisted: 0 },
    });
    const sharedOf = (properties: object[]) => ({ tool: 'shared' as const, result: listing([{ ...cutNode('A-1', 'Ana Si'), properties }]) });

    it('adds the fields of a starter read with the same title to the note-made key, and changes neither its title nor its cut label', () => {
      const { assembled } = assembleResults([note, starterOf('Ana Si', [prop('status', 'reviewed')])]);
      expect(assembled.lines.get('r1')).toContain('read by key');
      expect(assembled.lines.get('r1')).toContain('reviewed');
      expect(assembled.propertyKeys?.get('r1')).toEqual(['status']);
      expect(assembled.sentValues?.get('r1')?.map((value) => value.text)).toContain('reviewed');
      expect(assembled.keys.get('r1')).toMatchObject({ title: 'Ana Si' });
      expect(assembled.cutFacts?.get('r1')).toMatchObject({ title: 'Ana Si', titleCut: { limit: 6 } });
      expect(checkedTextOf(assembled).cuts?.get('r1')).toEqual(['Ana Si']);
    });

    it('adds nothing from a starter read with another title: the first reading stays whole', () => {
      const { assembled } = assembleResults([note, starterOf('Ana Silva Brown', [prop('status', 'reviewed')])]);
      expect(assembled.lines.get('r1')).not.toContain('reviewed');
      expect(assembled.propertyKeys?.get('r1')).toBeUndefined();
      expect(assembled.keys.get('r1')).toMatchObject({ title: 'Ana Si' });
      expect(assembled.cutFacts?.get('r1')).toMatchObject({ title: 'Ana Si' });
    });

    it('closes the key to later non-starter reads once a starter read has added its fields, so no property it added is replaced', () => {
      const { assembled } = assembleResults([note, starterOf('Ana Si', [prop('status', 'reviewed')]), sharedOf([prop('label_b', 'Bo')])]);
      expect(assembled.propertyKeys?.get('r1')).toEqual(['status']);
      expect(assembled.lines.get('r1')).toContain('reviewed');
      expect(assembled.lines.get('r1')).not.toContain('label_b');
      expect(assembled.sentValues?.get('r1')?.map((value) => value.text)).toContain('reviewed');
    });

    it('lists a new element that holds no node through the shared line writer: the cut marker in the line and the cut flag in the checked evidence', () => {
      const end = (stableId: string, title: string, cut: boolean) => ({ ref: nodeOf(stableId).ref, title, type: anchorType, ...(cut ? { truncated: { limit: 6 } } : {}) });
      const detail = { templateId: 'derived-edge-support', result: {
        ref: { sourceId: ref.sourceId, derived: { ruleId: 'r1', from: ref, to: nodeOf('A-2').ref } },
        type: 'LINKS', semantics: 'derived', rule: { id: 'r1', version: 1 }, from: end('A-1', 'Ana Si', true), to: end('A-2', 'Bo', false),
        supports: { count: { quality: 'exact', value: 0, scope: 's' }, groups: [] }, qualityFlags: [], warnings: [],
      } } as unknown as AskRunResult;
      const viaStarter = assembleResults([{ tool: 'get_elements', starter: { kind: 'elements', listed: listedElements(detail) ?? new Map(), notRead: [], partial: false, unlisted: 0 } }]).assembled;
      expect(viaStarter.lines.get('r1')).toContain('(cut at 6 bytes)');
      expect(viaStarter.sentValues?.get('r1')?.[0]).toMatchObject({ text: 'Ana Si', truncated: { limit: 6 } });
      expect(checkedTextOf(viaStarter).cuts?.get('r1')).toEqual(['Ana Si']);
    });
  });

  describe('a relationship key a note made, whose title is the type and then the title', () => {
    const nodes = [cutNode('A-1', 'Ana Si'), nodeOf('A-2'), nodeOf('A-3')];
    const prop = { key: 'label_c', value: 'wire', dataClass: 'text' as const, masked: false };
    const edgeRead = (title?: string) => {
      const withProps = { ...edges[0], properties: [prop] } as object;
      const listed = [...(listedElements(listing(nodes, [withProps])) ?? new Map()).values()].find((item) => item.edge !== undefined);
      if (listed === undefined) throw new Error('no edge listed');
      return { listed, result: listing(nodes, [withProps]), title: title ?? listed.title };
    };
    const noteOf = (title: string) => {
      const { listed } = edgeRead();
      const type = listed.type;
      const cited = title.startsWith(`${type}: `) ? title.slice(type.length + 2) : title;
      return { tool: 'ai-notes' as const, written: { sentences: [{ text: 'A note.', citations: [{ kind: 'relationship' as const, ref: listed.element as never, title: cited, type }] }], notRead: 0 } };
    };
    const relKey = (assembled: ReturnType<typeof assembleResults>['assembled']) => [...assembled.keys].find(([, element]) => element.kind === 'relationship')?.[0] ?? '';

    it('takes the evidence and the properties of an edge read with the same title, as an entity key does', () => {
      const first = edgeRead();
      const { assembled } = assembleResults([noteOf(first.title), { tool: 'shared', result: first.result }]);
      const key = relKey(assembled);
      expect(key).not.toBe('');
      expect(assembled.lines.get(key)).toContain('wire');
      expect(assembled.propertyKeys?.get(key)).toEqual(['label_c']);
      expect(assembled.relationshipEnds?.get(key)).toBeDefined();
      expect(assembled.sentValues?.get(key)?.map((value) => value.text)).toContain('wire');
    });

    it('takes what a starter read of the edge returned through extend, and leaves the title as the note had it', () => {
      const first = edgeRead();
      const starter = { tool: 'get_elements' as const, starter: { kind: 'elements' as const, listed: listedElements(first.result) ?? new Map(), notRead: [], partial: false, unlisted: 0 } };
      const { assembled } = assembleResults([noteOf(first.title), starter]);
      const key = relKey(assembled);
      expect(assembled.lines.get(key)).toContain('read by key');
      expect(assembled.lines.get(key)).toContain('wire');
      expect(assembled.propertyKeys?.get(key)).toEqual(['label_c']);
      expect(assembled.keys.get(key)?.title).toBe(first.title);
    });

    it('adds nothing from an edge read with another title', () => {
      const first = edgeRead();
      const { assembled } = assembleResults([noteOf(`${first.listed.type}: Another title`), { tool: 'shared', result: first.result }]);
      const key = relKey(assembled);
      expect(assembled.lines.get(key)).not.toContain('wire');
      expect(assembled.propertyKeys?.get(key)).toBeUndefined();
    });
  });

  it('keeps the first reading with none of its fields mixed with the later one, if the two ever disagree on a title (cut first, whole and different later)', () => {
    const ref = nodeOf('A-1').ref;
    const written = { sentences: [{ text: 'A note.', citations: [{ kind: 'entity' as const, ref, title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 }, type: anchorType }] }], notRead: 0 };
    const reads = [{ tool: 'ai-notes', written }, { tool: 'shared', result: listing([nodeOf('A-1', 'Ana Silva Brown')]) }];
    const input = { reads, scope: { request: {}, sourceId: 'demo' } as never, message: 'Which?' };
    const basis = answerBasisOf(input);
    if (basis === undefined) throw new Error('no basis');
    const { assembled } = basis;
    const outcome = outcomeOfDraft({ basis, input, modelRef: 'm', keptRows: [], lastNames: undefined, drafted: { status: 'drafted', sentences: [{ text: 'An element is listed.', cites: ['r1'] }], removed: 0, calls: 1, verdictFound: false, model: 'm' } });
    expect(assembled.keys.get('r1')).toMatchObject({ title: 'Ana Si' });
    expect(assembled.lines.get('r1')).not.toContain('Ana Silva Brown');
    expect(checkedTextOf(assembled).cuts?.get('r1')).toEqual(['Ana Si']);
    expect(outcome.kind === 'sentences' ? outcome.citations.find((citation) => citation.key === 'r1') : undefined).toMatchObject({ title: 'Ana Si…', titleCut: { limitBytes: 6 } });
  });

  it('lets the note that came first supply the title, the line and the facts, though a later result lists the element with another title', () => {
    const ref = nodeOf('A-1').ref;
    const written = { sentences: [{ text: 'A note.', citations: [{ kind: 'entity' as const, ref, title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 }, type: anchorType }] }], notRead: 0 };
    const { assembled } = assembleResults([{ tool: 'ai-notes', written }, { tool: 'shared', result: listing([nodeOf('A-1', 'Ana Silva')]) }]);
    expect(assembled.keys.get('r1')).toMatchObject({ title: 'Ana Si' });
    expect(assembled.lines.get('r1')).toContain('Ana Si');
    expect(assembled.lines.get('r1')).not.toContain('Ana Silva');
    expect(assembled.cutFacts?.get('r1')).toMatchObject({ title: 'Ana Si', titleCut: { limit: 6 } });
  });
});

describe('a retained list item after the blocks are assembled', () => {
  const anchorType = nodeOf('A-1').display.type;
  const base = expandResult();
  const result = askRunResultSchema.parse({ ...base, result: { ...base.result, nodes: [{ ...nodeOf('A-1', 'Ana Si'), display: { title: 'Ana Si', type: anchorType, truncated: { limit: 6 } } }, nodeOf('A-2')], edges: [] } });
  const input = { reads: [{ tool: 'shared', result }], scope: { request: {}, sourceId: 'demo' } as never, message: 'Which?' };
  const basis = answerBasisOf(input);
  if (basis === undefined) throw new Error('no basis');

  it('keeps the flag and the ellipsis on the citation of the item, and none on a whole element, in the assembled answer', () => {
    const judged = (cite: string) => outcomeOfDraft({ basis, input, modelRef: 'm', keptRows: [], lastNames: undefined, drafted: { status: 'drafted', sentences: [{ text: 'An element is listed.', cites: [cite] }], removed: 0, calls: 1, verdictFound: false, model: 'm' } });
    const cut = judged('r1');
    const whole = judged('r2');
    if (cut.kind !== 'sentences' || whole.kind !== 'sentences') throw new Error('not sentences');
    const combined = combineOutcomes([{ ...cut, list: true as const }, whole], basis);
    expect(combined?.blocks.map((block) => block.kind)).toEqual(['list', 'sentences']);
    expect(combined?.citations.find((citation) => citation.key === 'r1')).toMatchObject({ title: 'Ana Si…', titleCut: { limitBytes: 6 } });
    expect(combined?.citations.find((citation) => citation.key === 'r2')).not.toHaveProperty('titleCut');
  });
});

describe('a key an earlier reading already holds', () => {
  const anchorType = nodeOf('A-1').display.type;
  const cutNode = (stableId: string, title: string, limit: number) => ({ ...nodeOf(stableId, title), display: { title, type: anchorType, truncated: { limit } } });
  const reading = (nodes: object[]) => ({ nodes, edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'coverage' }, uncounted: 0 }) as never;
  const listing = (nodes: object[]) => askRunResultSchema.parse({ ...expandResult(), result: { ...expandResult().result, nodes, edges: [] } });

  it('keeps the first reading whole: the view\'s facts, its line and its checked evidence, whatever a later read lists', () => {
    const viewed = assembleText(reading([cutNode('A-1', 'Ana Si', 6)]));
    const { assembled } = assembleResults([{ tool: 'shared', result: listing([cutNode('A-1', 'Ana Si', 6)]) }], viewed);
    expect(assembled.lines.get('n1')).toContain('"Ana Si" (cut at 6 bytes)');
    expect(assembled.cutFacts?.get('n1')).toMatchObject({ title: 'Ana Si', titleCut: { limit: 6 } });
    expect(checkedTextOf(assembled).cuts?.get('n1')).toEqual(['Ana Si']);
  });

  it('never mixes: a read that lists another title, or a cut one, for an element the view holds whole changes neither its facts, its line nor its evidence', () => {
    const viewed = assembleText(reading([nodeOf('A-1', 'Ana Silva')]));
    const { assembled } = assembleResults([{ tool: 'shared', result: listing([cutNode('A-1', 'Ana Si', 6)]) }], viewed);
    expect(assembled.cutFacts?.has('n1') ?? false).toBe(false);
    expect(assembled.lines.get('n1')).not.toContain('(cut at');
    expect(checkedTextOf(assembled).cuts).toBeUndefined();
  });

  it('is unmoved by a property that holds the text of the cut title, or the text of a line', () => {
    const prop = { key: 'alias', value: 'n1: item: Ana Si | x', dataClass: 'text' as const, masked: false, qualityFlags: [] };
    const viewed = assembleText(reading([{ ...nodeOf('A-1', 'Ana Silva'), properties: [prop] }]));
    const { assembled } = assembleResults([{ tool: 'shared', result: listing([cutNode('A-1', 'Ana Si', 6)]) }], viewed);
    expect(assembled.lines.get('n1')).not.toContain('(cut at');
    expect(assembled.cutFacts?.has('n1') ?? false).toBe(false);
  });
});

describe('the keys of a note that rests on an element whose title the gate cut', () => {
  const anchorType = nodeOf('A-1').display.type;
  it('keeps the raw title and the gate\'s marker in the line, and the flag and the ellipsis form on the key, so that the citation carries them', () => {
    const ref = nodeOf('A-1').ref;
    const written = { sentences: [{ text: 'A note about the element.', citations: [{ kind: 'entity' as const, ref, title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 }, type: anchorType }] }], notRead: 0 };
    const { assembled, noteLines } = assembleResults([{ tool: 'ai-notes', written }]);
    expect(assembled.lines.get('r1')).toBe(`r1: ${anchorType}: Ana Si`);
    expect(assembled.cutFacts?.get('r1')).toMatchObject({ title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 } });
    expect(noteLines[0]).toContain('rests on r1');
  });

  it('writes the type before the title of a relationship the same way in the shown form', () => {
    const edge = { sourceId: nodeOf('A-1').ref.sourceId, type: 'SENT', from: 'A-1', to: 'A-2', stableId: 'e-1' };
    const written = { sentences: [{ text: 'A note.', citations: [{ kind: 'relationship' as const, ref: edge, title: 'Ana Si → Bo', shownTitle: 'Ana Si… → Bo', titleCut: { limit: 6 }, type: 'SENT' }] }], notRead: 0 };
    const { assembled } = assembleResults([{ tool: 'ai-notes', written }]);
    expect(assembled.cutFacts?.get('r1')).toMatchObject({ title: 'SENT: Ana Si → Bo', shownTitle: 'SENT: Ana Si… → Bo', titleCut: { limit: 6 } });
  });
});

describe('the output branches of an answer after tool steps, for an element the gate cut', () => {
  const anchorType = nodeOf('A-1').display.type;
  const cutNode = (stableId: string, title: string) => ({ ...nodeOf(stableId, title), display: { title, type: anchorType, truncated: { limit: 6 } } });
  const base = expandResult();
  const result = askRunResultSchema.parse({ ...base, result: { ...base.result, nodes: [cutNode('A-1', 'Ana Si'), nodeOf('A-2')], edges: [] } });
  const input = { reads: [{ tool: 'shared', result }], scope: { request: {}, sourceId: 'demo' } as never, message: 'Which?' };
  const basis = answerBasisOf(input);
  if (basis === undefined) throw new Error('no basis');
  const base2 = { basis, input, modelRef: 'm', keptRows: [0], lastNames: undefined };
  const citationsOfOutcome = (outcome: ReturnType<typeof outcomeOfDraft>) => ('citations' in outcome ? outcome.citations : []);

  it('writes the flag and the ellipsis on the citation of a sentence', () => {
    const outcome = outcomeOfDraft({ ...base2, drafted: { status: 'drafted', sentences: [{ text: 'An element is listed.', cites: ['r1'] }], removed: 0, calls: 1, verdictFound: false, model: 'm' } });
    expect(outcome.kind).toBe('sentences');
    expect(citationsOfOutcome(outcome).find((citation) => citation.key === 'r1')).toMatchObject({ title: 'Ana Si…', titleCut: { limitBytes: 6 } });
  });

  it('writes the flag and the ellipsis on the citation of a retained table row, and none on an element that was whole', () => {
    const table = { columns: ['Element'], rows: [{ cells: ['Ana Si'], cites: ['r1'] }, { cells: [nodeOf('A-2').display.title], cites: ['r2'] }], uncited: 0 };
    const outcome = outcomeOfDraft({ ...base2, keptRows: [0, 1], drafted: { status: 'drafted', table, sentences: [{ text: 'Ana Si', cites: ['r1'] }], removed: 0, calls: 1, verdictFound: false, model: 'm' } });
    expect(outcome.kind).toBe('table');
    const citations = citationsOfOutcome(outcome);
    expect(citations.find((citation) => citation.key === 'r1')).toMatchObject({ title: 'Ana Si…', titleCut: { limitBytes: 6 } });
    expect(citations.find((citation) => citation.key === 'r2')).not.toHaveProperty('titleCut');
  });
});

describe('a relationship the notes cite, and one a listing names without holding it', () => {
  const anchorType = nodeOf('A-1').display.type;
  const reading = (nodes: object[]) => ({ nodes, edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'coverage' }, uncounted: 0 }) as never;
  const prop = { key: 'alias', value: 'Ana Si', dataClass: 'text' as const, masked: false, qualityFlags: [] };
  const cutNode = (title: string) => ({ ...nodeOf('A-1', title), display: { title, type: anchorType, truncated: { limit: 6 } } });
  const listing = (nodes: object[]) => askRunResultSchema.parse({ ...expandResult(), result: { ...expandResult().result, nodes, edges: [] } });

  const noteEdge = (ends: { from: { text: string; cut: boolean }; to: { text: string; cut: boolean } }, type = 'SENT') => {
    const ref = { sourceId: nodeOf('A-1').ref.sourceId, type, from: 'A-1', to: 'A-2', stableId: 'e-1' };
    const shown = `${ends.from.text}${ends.from.cut ? '…' : ''} → ${ends.to.text}${ends.to.cut ? '…' : ''}`;
    const written = { sentences: [{ text: 'A note.', citations: [{ kind: 'relationship' as const, ref, title: `${ends.from.text} → ${ends.to.text}`, shownTitle: shown, titleCut: { limit: 6 }, ends, type }] }], notRead: 0 };
    return assembleResults([{ tool: 'ai-notes', written }]).assembled;
  };

  it('fits a long edge supplied by the notes end by end, so the cut second end stays and the citation stays within its bound', () => {
    const assembled = noteEdge({ from: { text: 'a'.repeat(900), cut: false }, to: { text: 'Bo Li', cut: true } }, 'T'.repeat(500));
    const facts = assembled.cutFacts?.get('r1');
    const title = citationTitleOf(facts?.shownTitle, true, facts?.shownEnds) ?? '';
    expect(title.length).toBeLessThanOrEqual(400);
    expect(title.endsWith(' → Bo Li…')).toBe(true);
  });

  it('holds the raw start of each cut end of an edge cited alone in the checked evidence, from the facts of its read, with no marker in its line and no entry among its properties', () => {
    const assembled = noteEdge({ from: { text: 'Ana Si', cut: true }, to: { text: 'Bo Li', cut: true } });
    expect(assembled.lines.get('r1')).not.toContain('(cut at');
    expect(assembled.sentValues?.get('r1') ?? []).toEqual([]);
    expect(checkedTextOf(assembled).cuts?.get('r1')).toEqual(['Ana Si', 'Bo Li']);
  });

  it('does the same for an edge a search aggregate hit names and for a derived relationship, which hold no node and no edge', () => {
    const search = {
      templateId: 'search',
      result: {
        sourceId: nodeOf('A-1').ref.sourceId, exact: [{ ...nodeOf('A-1', 'Ana Si'), display: { title: 'Ana Si', type: anchorType, truncated: { limit: 6 } } }], exactMatches: [], cap: 25, searchable: true, counts: { exact: { quality: 'exact', value: 1, scope: 's' } }, disabledTypes: [],
        related: { hits: [], count: { quality: 'exact', value: 0, scope: 's' }, searchable: true, disabledTypes: [] },
        evidence: { hits: [{ aggregate: { type: 'HOLDS', from: nodeOf('A-1').ref, to: nodeOf('A-2').ref }, members: [{ records: [{ sourceRecordId: 'r' }] }], memberCount: { quality: 'exact', value: 1, scope: 'm' }, rules: [] }], count: { quality: 'exact', value: 1, scope: 's' }, searchable: true, disabledRelationshipTypes: [] },
        failures: [], dropped: {}, warnings: [], elapsedMs: 1,
      },
    } as unknown as AskRunResult;
    const { assembled } = assembleResults([{ tool: 'search', result: search }]);
    const edgeKey = [...assembled.keys].find(([, element]) => element.kind === 'relationship')?.[0] ?? '';
    expect(assembled.cutFacts?.get(edgeKey)?.shownEnds?.from).toEqual({ text: 'Ana Si', cut: true });
    expect(checkedTextOf(assembled).cuts?.get(edgeKey)).toEqual(['Ana Si']);
    const end = (id: string, title: string, cut: boolean) => ({ ref: nodeOf(id).ref, title, type: anchorType, ...(cut ? { truncated: { limit: 6 } } : {}) });
    const derived = {
      templateId: 'derived-edge-support',
      result: { ref: { sourceId: nodeOf('A-1').ref.sourceId, derived: { ruleId: 'r1', from: nodeOf('A-1').ref, to: nodeOf('A-2').ref } }, type: 'LINKS', semantics: 'derived', rule: { id: 'r1', version: 1 }, from: end('A-1', 'Ana Si', true), to: end('A-2', 'Bo', false), supports: { count: { quality: 'exact', value: 0, scope: 's' }, groups: [] }, qualityFlags: [], warnings: [] },
    } as unknown as AskRunResult;
    const second = assembleResults([{ tool: 'derived', result: derived }]).assembled;
    const derivedKey = [...second.keys].find(([, element]) => element.kind === 'relationship')?.[0] ?? '';
    expect(checkedTextOf(second).cuts?.get(derivedKey)).toEqual(['Ana Si']);
  });
});
