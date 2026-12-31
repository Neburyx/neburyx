import { cutOf as displayCutOf, shownTitle, shownTitleOf } from '../cut/cut-label.js';
import type { ElementRef, SummaryFailureKind, GraphEdge, GraphNode, SummaryRequest, SummaryResponse } from '@neburyx/contracts';
import type { ApiFailure, ApiResult } from '../api/client.js';

import { viewRefsOf } from '../exports/export-attempt.js';
import { reasonOf } from '../failure-words.js';
import { edgeKey, elementKey } from '../state/keys.js';
import type { LoadedGraph } from '../state/loaded-graph.js';
import { isAiOff } from '../api/ai-off.js';

export type DraftResponse = Extract<SummaryResponse, { status: 'ok' | 'partial' }>;
type UnsupportedResponse = Extract<SummaryResponse, { status: 'unsupported' }>;
type TooLargeResponse = Extract<SummaryResponse, { status: 'tooLarge' }>;

/** The references of what the canvas shows, as the request of a summary takes them: never their content. */
export function summaryRequestOf(graph: LoadedGraph, investigationId: string, sourceId: string, mask: boolean): SummaryRequest {
  return { investigationId, sourceId, ...(mask ? { mask: true as const } : {}), ...viewRefsOf(graph) };
}

export interface CitationEntry {
  readonly key: string;
  readonly number: number;
  readonly kind: 'entity' | 'relationship';
  readonly graphKey: string;
  /** What the person saw of the element when the draft arrived; undefined when the graph did not hold it then. */
  readonly label: string | undefined;
  /** What the graph held of a relationship when the draft arrived: its type and its two ends. Absent for an entity, or when the graph did not hold the relationship or either end. */
  readonly shape?: CitationShape | undefined;
  /** The limit of the read when the element, or a property or title the answer may quote, was cut; absent for a whole element, a masked one or one the read did not return. */
  readonly cut?: { readonly limit: number } | undefined;
  /** The limit of the read when the title of the element was cut: the row says so with its own chip; absent for a whole title, a masked or an unread element. */
  readonly titleCut?: { readonly limit: number } | undefined;
}

export interface CitationEnd {
  readonly key: string;
  /** The type as the source names it: what makes two ends the same shape. */
  readonly type: string;
  /** The type as the source profile names it for a person. */
  readonly typeName: string;
  readonly title: string;
}

interface CitationShape {
  readonly relationshipType: string;
  readonly from: CitationEnd;
  readonly to: CitationEnd;
}

const titleOf = (node: GraphNode): string => (shownTitle(node.display) === '' ? node.ref.stableId : shownTitle(node.display));

function shapeOf(edge: GraphEdge, nodes: ReadonlyMap<string, GraphNode>, typeName: (type: string) => string): CitationShape | undefined {
  const from = nodes.get(elementKey(edge.from));
  const to = nodes.get(elementKey(edge.to));
  if (from === undefined || to === undefined) return undefined;
  const end = (node: GraphNode): CitationEnd => ({ key: elementKey(node.ref), type: node.display.type, typeName: typeName(node.display.type), title: titleOf(node) });
  return { relationshipType: edge.type, from: end(from), to: end(to) };
}

/** The cut of a cited element's title: what the element holds now when the view has it, which a mask in force removes; the limit the citation recorded only when the view does not hold the element and the row's label is the stored title. */
function titleCutOf(node: GraphNode | undefined, stored: { readonly limitBytes: number } | undefined): { readonly limit: number } | undefined {
  if (node !== undefined) return displayCutOf(node.display);
  return stored === undefined ? undefined : { limit: stored.limitBytes };
}

/** The limit of the read when an element's title, or a property an answer may quote, was cut; a masked property shows no label, and neither does a title the gate flagged as masked. */
export function cutOf(element: { readonly display?: { readonly truncated?: { readonly limit: number } | undefined; readonly masked?: true | undefined } | undefined; readonly properties: readonly { readonly masked: boolean; readonly truncated?: { readonly limit: number } | undefined }[] }): { readonly limit: number } | undefined {
  return displayCutOf(element.display ?? {}) ?? element.properties.find((property) => !property.masked && property.truncated !== undefined)?.truncated;
}

function relationshipLabel(edge: GraphEdge, nodes: ReadonlyMap<string, GraphNode>): string {
  const end = (ref: ElementRef): string => shownTitleOf(nodes.get(elementKey(ref))) || ref.stableId;
  return `${end(edge.from)} → ${end(edge.to)} · ${edge.type}`;
}

/** The numbers 1, 2, 3 of the cited elements in the order of their first citation, then those of the response that no sentence cites; one number for one key. The labels are fixed here, from the graph the person holds, so a later change of the graph never rewrites a draft. */
export function citationEntries(response: { readonly sentences: readonly { readonly cites: readonly string[] }[]; readonly citations: readonly (DraftResponse['citations'][number] & { readonly title?: string; readonly titleCut?: { readonly limitBytes: number } | undefined })[] }, graph: LoadedGraph, typeName: (type: string) => string = (type) => type): readonly CitationEntry[] {
  const nodes = new Map(graph.nodes.map((node) => [elementKey(node.ref), node]));
  const edges = new Map(graph.edges.map((edge) => [edgeKey(edge.ref), edge]));
  const known = new Map(response.citations.map((citation) => [citation.key, citation]));
  const order: string[] = [];
  for (const sentence of response.sentences) for (const key of sentence.cites) if (known.has(key) && !order.includes(key)) order.push(key);
  for (const citation of response.citations) if (!order.includes(citation.key)) order.push(citation.key);
  return order.flatMap((key, index) => {
    const citation = known.get(key);
    if (citation === undefined) return [];
    const { ref } = citation;
    if ('entityType' in ref) {
      const node = nodes.get(elementKey(ref));
      return [{ key, number: index + 1, kind: citation.kind, graphKey: elementKey(ref), label: node === undefined ? citation.title : titleOf(node), ...(node === undefined || cutOf(node) === undefined ? {} : { cut: cutOf(node) }), ...(titleCutOf(node, citation.titleCut) === undefined ? {} : { titleCut: titleCutOf(node, citation.titleCut) }) }];
    }
    const edge = edges.get(edgeKey(ref));
    const shape = edge === undefined ? undefined : shapeOf(edge, nodes, typeName);
    return [{ key, number: index + 1, kind: citation.kind, graphKey: edgeKey(ref), label: edge === undefined ? citation.title : relationshipLabel(edge, nodes), ...(shape === undefined ? {} : { shape }), ...(edge === undefined || cutOf(edge) === undefined ? {} : { cut: cutOf(edge) }) }];
  });
}

export type PressOutcome = { readonly kind: 'select' } | { readonly kind: 'note'; readonly text: string };

/** What a press on a citation does: select the element when it is drawn, else say why it cannot be. Nothing is read. */
export function pressOf(entry: CitationEntry, drawn: ReadonlySet<string>, held: ReadonlySet<string>, copy: { readonly outsideView: string; readonly gone: string }): PressOutcome {
  if (drawn.has(entry.graphKey)) return { kind: 'select' };
  return { kind: 'note', text: held.has(entry.graphKey) ? copy.outsideView : copy.gone };
}

export type SummaryOutcome =
  | { readonly kind: 'unsupported'; readonly response: UnsupportedResponse }
  | { readonly kind: 'too-large'; readonly response: TooLargeResponse }
  | { readonly kind: 'time-limit' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed'; readonly failureKind: SummaryFailureKind }
  | { readonly kind: 'request-failed'; readonly failure: ApiFailure }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'source-changed' }
  | { readonly kind: 'cleared'; readonly reason: 'investigation' | 'masking' | 'changed' | 'repointed' | 'unresolved' };

/** What an answer of the server is to the panel: a draft to show, or the outcome to say. */
export function settledOf(result: ApiResult<SummaryResponse>): { readonly draft: DraftResponse } | { readonly outcome: SummaryOutcome } {
  if (!result.ok) return { outcome: outcomeOfFailure(result.failure) };
  const response = result.value;
  switch (response.status) {
    case 'ok':
    case 'partial':
      return { draft: response };
    case 'unsupported':
      return { outcome: { kind: 'unsupported', response } };
    case 'tooLarge':
      return { outcome: { kind: 'too-large', response } };
    case 'timeLimit':
      return { outcome: { kind: 'time-limit' } };
    case 'failed':
      return { outcome: { kind: 'failed', failureKind: response.kind } };
    default:
      return response satisfies never;
  }
}

function outcomeOfFailure(failure: ApiFailure): SummaryOutcome {
  const reason = reasonOf(failure);
  if (failure.code === 'ASK_UNSUPPORTED' || isAiOff(failure)) return { kind: 'unavailable' };
  if ((failure.code === 'CONFLICT' && reason === 'source-changed') || failure.code === 'ABORTED') return { kind: 'source-changed' };
  return { kind: 'request-failed', failure };
}

/** Whether the person changed the text of any sentence of the draft. */
export const editedOf = (draft: { readonly response: DraftResponse; readonly edits: ReadonlyMap<number, string> }): boolean => [...draft.edits].some(([index, edited]) => edited !== draft.response.sentences[index]?.text);

/** How many sentences of the draft the server says Copy to notes will keep. */
export const storableCountOf = (response: DraftResponse): number => response.sentences.filter((sentence) => sentence.storable).length;
