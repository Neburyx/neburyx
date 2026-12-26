import { ASSISTANT_VIEW_KEYS_MAX, type ElementRefs, type HiddenTypes, type SummaryReading } from '@neburyx/contracts';
import { canonicalText } from '../questions/canonical.js';
import type { AssistantContextTurn } from './thread-store.js';

import { titleText } from '../case-summary/assemble.js';

type EntityRef = AssistantContextTurn['entities'][number]['ref'];

/** A node as the context holds it: its title, its type and the limit the gate cut its title to, when it did. */
const shownOf = (node: SummaryReading['nodes'][number]): { readonly title: string; readonly type: string; readonly cut?: number } => ({ title: node.display.title, type: node.display.type, ...(node.display.truncated === undefined ? {} : { cut: node.display.truncated.limit }) });

export interface TurnContext {
  /** What the router is given of the thread: one line for each turn and one for each element it names by key. */
  readonly text: string;
  /** The reference of each key of this turn; a key that is not here names nothing. */
  readonly keys: ReadonlyMap<string, EntityRef>;
  /** What the analyst sees of the element of each key: its title as the masking of this message gives it, and its entity type's display name. */
  readonly shown: ReadonlyMap<string, { readonly title: string; readonly type: string }>;
  /** What the router is also given of the elements in view, written by `withView`: each with a key of the same table, so that "this account" can be named. */
  readonly viewText?: string;
  /** The keys that stand for an element only the view holds: the title it shows is its id, and a clarification reads its title through the gate. */
  readonly fromView?: ReadonlySet<string>;
  /** The keys, the elements of the last turn first, then those of the turns before it newest first, each key once. */
  readonly recent: readonly string[];
}

type RelationshipRef = Exclude<AssistantContextTurn['citationRefs'][number], EntityRef>;

export const canonical = (ref: EntityRef): string => JSON.stringify([ref.sourceId, ref.entityType, ref.stableId]);
const isEntity = (ref: object): ref is EntityRef => 'entityType' in ref;

/** The relationships the turns cited, newest turn first, each once and no more than a view may name: the references of an earlier turn, never anything it said. */
function relationshipsOf(turns: readonly AssistantContextTurn[], sourceId: string): readonly RelationshipRef[] {
  const seen = new Map<string, RelationshipRef>();
  for (const turn of turns.toReversed()) for (const ref of turn.citationRefs) if (!isEntity(ref) && ref.sourceId === sourceId && seen.size < ASSISTANT_VIEW_KEYS_MAX) seen.set(canonicalText(ref), ref);
  return [...seen.values()];
}

function refsOf(turn: AssistantContextTurn, sourceId: string): readonly EntityRef[] {
  const cited = turn.citationRefs.filter(isEntity);
  return [...turn.entities.map((entity) => entity.ref), ...cited].filter((ref) => ref.sourceId === sourceId);
}

/** The turn as the context holds it when what it asked is not to be told. */
function withoutName(turn: AssistantContextTurn): AssistantContextTurn {
  const { intent: _intent, ...kept } = turn;
  return { ...kept, unnamed: true };
}

/** The turns with what each asked left out unless its name is one the person is offered now. */
export const namingOffered = (turns: readonly AssistantContextTurn[], offered: (intent: string) => boolean): readonly AssistantContextTurn[] => turns.map((turn) => (turn.intent === undefined || offered(turn.intent) ? turn : withoutName(turn)));

function lineOf(turn: AssistantContextTurn, keyOf: (ref: EntityRef) => string | undefined): string {
  const asked = turn.unnamed === true ? 'ask' : `ask "${turn.intent ?? ''}"`;
  const head = turn.route === 'refuse' ? 'refused' : turn.route === 'view' ? 'view' : asked;
  if (turn.outcome === 'waiting') return `${head}; waiting for the analyst's confirmation, nothing was read for it`;
  if (turn.outcome === 'refused') return `${head}${turn.cause === undefined ? '' : ` (${turn.cause})`}${turn.route === 'refuse' ? '' : ' refused'}`;
  const roles = turn.entities.flatMap((entity) => {
    const key = keyOf(entity.ref);
    return key === undefined ? [] : [turn.unnamed === true ? key : `${entity.role} = ${key}`];
  });
  const cited = [...new Set(turn.citationRefs.filter(isEntity).flatMap((ref) => keyOf(ref) ?? []))];
  return [head, roles.length === 0 ? undefined : `ran for ${roles.join(', ')}`, cited.length === 0 ? undefined : `cited ${cited.join(', ')}`].filter((part) => part !== undefined).join('; ');
}

/**
 * What the router is given of the last turns of the person's thread: each turn as its route, its intent, the elements it ran for each role and the elements it cited, and each element as a key of this turn and its title as the analyst sees it.
 * The elements are read again through the gate for this message, so masking and access are as of now, and an element the gate does not give back has no key. Absent when the thread has no turn.
 */
export async function buildContext(options: { readonly turns: readonly AssistantContextTurn[]; readonly sourceId: string; readonly read: (refs: ElementRefs) => Promise<SummaryReading> }): Promise<TurnContext | undefined> {
  const { turns, sourceId } = options;
  if (turns.length === 0) return undefined;
  const wanted = new Map<string, EntityRef>();
  for (const turn of turns) for (const ref of refsOf(turn, sourceId)) wanted.set(canonical(ref), ref);
  const titles = new Map<string, { readonly title: string; readonly type: string; readonly cut?: number }>();
  const relationships = relationshipsOf(turns, sourceId);
  let readEdges: SummaryReading['edges'] = [];
  const nodesRead = new Map<string, { readonly title: string; readonly type: string; readonly cut?: number }>();
  if (wanted.size > 0 || relationships.length > 0) {
    const reading = await options.read({ entities: [...wanted.values()], edges: relationships.filter((ref) => 'stableId' in ref) as ElementRefs['edges'], aggregates: relationships.filter((ref) => 'aggregate' in ref) as ElementRefs['aggregates'], derived: relationships.filter((ref) => 'derived' in ref) as ElementRefs['derived'] });
    for (const node of reading.nodes) {
      nodesRead.set(canonical(node.ref), shownOf(node));
      if (wanted.has(canonical(node.ref))) titles.set(canonical(node.ref), shownOf(node));
    }
    readEdges = reading.edges;
    // the two ends of a relationship are read through the gate too, as the person sees them under this message's masking; a relationship whose end the gate does not give back is left out
    const ends = new Map<string, EntityRef>();
    for (const edge of readEdges) for (const end of [edge.from, edge.to]) if (!nodesRead.has(canonical(end)) && ends.size < ASSISTANT_VIEW_KEYS_MAX) ends.set(canonical(end), end);
    if (ends.size > 0) {
      const more = await options.read({ entities: [...ends.values()], edges: [], aggregates: [], derived: [] });
      for (const node of more.nodes) nodesRead.set(canonical(node.ref), shownOf(node));
    }
    readEdges = readEdges.filter((edge) => nodesRead.has(canonical(edge.from)) && nodesRead.has(canonical(edge.to)));
  }
  const keys = new Map<string, EntityRef>();
  const keyByRef = new Map<string, string>();
  const keyOf = (ref: EntityRef): string | undefined => keyByRef.get(canonical(ref));
  for (const [name, ref] of wanted) {
    if (!titles.has(name)) continue;
    const key = `c${keys.size + 1}`;
    keys.set(key, ref);
    keyByRef.set(name, key);
  }
  const recent = [...new Set(turns.toReversed().flatMap((turn) => refsOf(turn, sourceId).flatMap((ref) => keyOf(ref) ?? [])))];
  const shown = new Map([...keys].map(([key, ref]) => [key, { title: titles.get(canonical(ref))?.title ?? '', type: titles.get(canonical(ref))?.type ?? '' }]));
  const lines = turns.map((turn, index) => `${index + 1}. ${lineOf(turn, keyOf)}`);
  const elements = [...keys].map(([key, ref]) => {
    const shown = titles.get(canonical(ref));
    return `${key} | ${titleText(shown?.title ?? '', shown?.cut === undefined ? undefined : { limit: shown.cut })} | ${JSON.stringify(shown?.type ?? '')}`;
  });
  const endTitle = (ref: EntityRef): string => {
    const end = nodesRead.get(canonical(ref));
    return (end?.title.trim() ?? '') === '' ? JSON.stringify(ref.stableId) : titleText(end?.title ?? ref.stableId, end?.cut === undefined ? undefined : { limit: end.cut });
  };
  const edgeLines = readEdges.slice(0, ASSISTANT_VIEW_KEYS_MAX).map((edge) => `${JSON.stringify(edge.type)} | ${endTitle(edge.from)} → ${endTitle(edge.to)}`);
  const text = ['Earlier turns of this thread, oldest first:', ...lines, ...(elements.length === 0 ? [] : ['', 'Elements of those turns, by key | title | type:', ...elements]), ...(edgeLines.length === 0 ? [] : ['', 'Relationships those turns cited (not keyed, never cited), type | from → to:', ...edgeLines])].join('\n');
  return { text, keys, shown, recent };
}

/** The references of a view that name only what the person's view of the source holds; all of them when nothing is hidden from the person. A key is the client's own text, so it is judged here as no read judges it. */
function shownRefs(view: ElementRefs, hidden: HiddenTypes | undefined): ElementRefs {
  if (hidden === undefined) return view;
  const { entityTypes, relationshipTypes, derivedRules } = hidden.shown;
  const holds = (...types: readonly string[]): boolean => types.every((type) => entityTypes.includes(type));
  return {
    entities: view.entities.filter((ref) => holds(ref.entityType)),
    edges: view.edges.filter((ref) => relationshipTypes.includes(ref.type) && holds(ref.from, ref.to)),
    aggregates: view.aggregates.filter(({ aggregate }) => relationshipTypes.includes(aggregate.type) && holds(aggregate.from.entityType, aggregate.to.entityType)),
    derived: view.derived.filter(({ derived }) => derivedRules.includes(derived.ruleId) && holds(derived.from.entityType, derived.to.entityType)),
  };
}

const NO_VIEW = '(none)';
/** What ends the line of an element in view that the analyst has selected on the canvas. */
const SELECTED_MARK = ' (selected)';
/** What ends the line of the entity the thread was opened on, when it is in view; it comes after the selected mark. */
const ANCHOR_MARK = ' (anchor)';

/**
 * The elements in view as the router names them: each entity not already in the thread's context gets the next key of the same table (`c4`), with its type and its id as the client sent them, and each relationship a key
 * of its own with its type and the two ends the client's key holds; at most as many as a view may name. A key resolves only to a reference that came from the view or from the thread: nothing the model writes is taken for one. No element is read, so
 * nothing here is a title. A relationship's key names nothing a role can take. The thread's own text is left as it was, for the calls that are given the elements themselves.
 */
export function withView(context: TurnContext | undefined, sent: ElementRefs, sourceId: string, selected?: ElementRefs, anchor?: EntityRef, hidden?: HiddenTypes): TurnContext {
  const view = shownRefs(sent, hidden);
  const keys = new Map(context?.keys);
  const shown = new Map(context?.shown);
  const heldKey = new Map([...keys].map(([key, ref]) => [canonical(ref), key]));
  const fromView = new Set<string>();
  // the elements the analyst has selected: their lines end in the mark the router's prompt explains
  const marked = new Set([...(selected?.entities ?? []), ...(selected?.edges ?? []), ...(selected?.aggregates ?? []), ...(selected?.derived ?? [])].map((ref) => canonicalText(ref)));
  const markOf = (ref: object): string => (marked.has(canonicalText(ref)) ? SELECTED_MARK : '');
  // the entity the thread was opened on: only an entity of this source in view can carry the mark, and nothing is added to the view for it
  const anchorText = anchor === undefined || anchor.sourceId !== sourceId ? undefined : canonical(anchor);
  const entityMark = (ref: EntityRef): string => `${markOf(ref)}${anchorText !== undefined && canonical(ref) === anchorText ? ANCHOR_MARK : ''}`;
  let number = Math.max(0, ...[...keys.keys()].map((key) => Number(key.slice(1))));
  const lines: string[] = [];
  const entities: string[] = [];
  for (const ref of view.entities) {
    if (ref.sourceId !== sourceId || lines.length + entities.length >= ASSISTANT_VIEW_KEYS_MAX) continue;
    const held = heldKey.get(canonical(ref));
    if (held !== undefined) {
      entities.push(`${held} | ${JSON.stringify(ref.entityType)} | ${JSON.stringify(ref.stableId)} (also in the earlier turns)${entityMark(ref)}`);
      continue;
    }
    number += 1;
    const key = `c${number}`;
    keys.set(key, ref);
    shown.set(key, { title: ref.stableId, type: ref.entityType });
    heldKey.set(canonical(ref), key);
    fromView.add(key);
    entities.push(`${key} | ${JSON.stringify(ref.entityType)} | ${JSON.stringify(ref.stableId)}${entityMark(ref)}`);
  }
  const relationship = (detail: string, ref: object): void => {
    if (lines.length + entities.length >= ASSISTANT_VIEW_KEYS_MAX) return;
    number += 1;
    lines.push(`c${number} | ${detail}${markOf(ref)}`);
  };
  for (const edge of view.edges) if (edge.sourceId === sourceId) relationship(`relationship | ${JSON.stringify(edge.type)} | ${JSON.stringify(edge.from)} → ${JSON.stringify(edge.to)} | ${JSON.stringify(edge.stableId)}`, edge);
  for (const edge of view.aggregates) if (edge.sourceId === sourceId) relationship(`relationship | ${JSON.stringify(edge.aggregate.type)} | ${JSON.stringify(edge.aggregate.from.stableId)} → ${JSON.stringify(edge.aggregate.to.stableId)} | aggregate`, edge);
  for (const edge of view.derived) if (edge.sourceId === sourceId) relationship(`relationship | ${JSON.stringify(edge.derived.ruleId)} | ${JSON.stringify(edge.derived.from.stableId)} → ${JSON.stringify(edge.derived.to.stableId)} | derived`, edge);
  const listed = [...entities, ...lines];
  const viewText = listed.length === 0 ? NO_VIEW : ['Elements in view, by key | what | type or relationship | id or ends (the key names the element in `elements`):', ...listed].join('\n');
  return { text: context?.text ?? '', keys, shown, recent: context?.recent ?? [], viewText, fromView };
}
