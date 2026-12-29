import { readViewKeys, type AskIntent, type EdgeRef, type ElementRef, type ElementRefs, type ExtensionRequest, type HiddenTypes, THREAD_GIVEN_MAX } from '@neburyx/contracts';
import { canonicalText } from '../questions/canonical.js';
import { chunksOf } from './analysis-input.js';
import { roleEntityType } from './clarification.js';
import { tellableValues, typeParametersOf } from './permitted-folder.js';

/*
 * The model writes the values of a read, so a line about the read tells one only when the person holds it already: it stands in their message, or it is an element of the view, of the thread or of
 * a read the gate gave in this turn, or it is a value the product showed them and signed, which a confirmation, a continue or a choice sends back. The name of a type or of a derived rule is told when
 * their view of the source declares it.
 */

interface Held {
  message: string;
  readonly sentBack: Set<string>;
  readonly elements: Map<string, { readonly sourceId: string; readonly entityType: string }[]>;
  /** What a model of this turn was given the text of, by reference; `givenUnknown` when some of it cannot be named. */
  readonly given: Map<string, ElementRef | EdgeRef>;
  givenUnknown: boolean;
}

const requests = new WeakMap<ExtensionRequest, Held>();

function heldBy(request: ExtensionRequest): Held {
  let found = requests.get(request);
  if (found === undefined) {
    found = { message: '', sentBack: new Set(), elements: new Map(), given: new Map(), givenUnknown: false };
    requests.set(request, found);
  }
  return found;
}

export function shareHeld(from: ExtensionRequest, to: ExtensionRequest): void {
  requests.set(to, heldBy(from));
}

export function holdMessage(request: ExtensionRequest, message: string): void {
  heldBy(request).message = message;
}

/** Holds the values of a token the product signed after showing them, once the token is verified. */
export function holdSentBack(request: ExtensionRequest, values: Readonly<Record<string, string>>): void {
  const { sentBack } = heldBy(request);
  for (const value of Object.values(values)) sentBack.add(value);
}

/** Holds every element of what the view, the thread or the gate gave: whatever names a source, a type and an id. */
export function holdElements(request: ExtensionRequest, given: unknown): void {
  if (typeof given !== 'object' || given === null) return;
  if ('sourceId' in given && 'entityType' in given && 'stableId' in given && typeof given.sourceId === 'string' && typeof given.entityType === 'string' && typeof given.stableId === 'string') {
    const { sourceId, entityType, stableId } = given;
    const { elements } = heldBy(request);
    elements.set(stableId, [...(elements.get(stableId) ?? []), { sourceId, entityType }]);
    return;
  }
  for (const value of Object.values(given)) holdElements(request, value);
}

/** Notes what a model is given the text of: the thread keeps these references with the answer, so that a sentence that names an element it does not cite is checked too. */
export function noteGiven(request: ExtensionRequest, refs: Iterable<ElementRef | EdgeRef>): void {
  const { given } = heldBy(request);
  for (const ref of refs) given.set(canonicalText(ref), ref);
}

/** A model was given text whose elements cannot all be named: the turn keeps no list. */
export function noteGivenUnknown(request: ExtensionRequest): void {
  heldBy(request).givenUnknown = true;
}

/** Every reference noted for the turn with those the answer's own text was written from; nothing when the list would not be complete. */
export function givenOf(request: ExtensionRequest, written: readonly (ElementRef | EdgeRef)[]): (ElementRef | EdgeRef)[] | undefined {
  const { given, givenUnknown } = heldBy(request);
  if (givenUnknown) return undefined;
  const all = new Map(given);
  for (const ref of written) all.set(canonicalText(ref), ref);
  return all.size > THREAD_GIVEN_MAX ? undefined : [...all.values()];
}

/** A saved pattern is named by the product under this key; a question type may declare an input of the same name, which is a value like any other. */
const isPatternKey = (intent: AskIntent | undefined, name: string): boolean => name === 'pattern' && intent?.parameters.includes(name) !== true;

function declared(request: ExtensionRequest, sourceId: string, kind: keyof HiddenTypes['shown'], name: string): boolean {
  const view = request.typeDescriptions?.(sourceId);
  if (view === undefined) return false;
  return kind === 'derivedRules' ? view.derivedRules?.includes(name) === true : view[kind].some(({ type }) => type === name);
}

/** The values a line may tell: the others are left out. A saved pattern's key is no part of a subject and stays. */
export function toldValues(request: ExtensionRequest, sourceId: string, intent: AskIntent | undefined, values: Readonly<Record<string, string>>): Record<string, string> {
  const { message, sentBack, elements } = heldBy(request);
  const types = intent === undefined ? undefined : typeParametersOf(intent);
  return Object.fromEntries(
    Object.entries(values).filter(([name, value]) => {
      if (isPatternKey(intent, name) || message.includes(value)) return true;
      const kind = types?.get(name);
      if (kind !== undefined) return declared(request, sourceId, kind, value);
      if (sentBack.has(value)) return true;
      const placed = intent === undefined ? undefined : roleEntityType(intent, name);
      const entityType = placed?.startsWith('$') === true ? values[placed.slice(1)] : placed;
      return (elements.get(value) ?? []).some((held) => (entityType === undefined || held.entityType === entityType) && request.hiddenTypes?.(held.sourceId)?.shown.entityTypes.includes(held.entityType) !== false);
    }),
  );
}

/** Of the elements the parameters of a read name, those the person has already; the others are made of values the model wrote. */
export function heldBindings<T extends { readonly role: string; readonly ref: { readonly stableId: string } }>(request: ExtensionRequest, sourceId: string, intent: AskIntent | undefined, bindings: readonly T[]): T[] {
  return bindings.filter(({ role, ref }) => role in toldValues(request, sourceId, intent, { [role]: ref.stableId }));
}

/**
 * The values of a clarification that each choice sends back to the person, beside the role that is asked for: the intent's own inputs. Undefined when one of them names a type the person does not see, or
 * is an id or a text they do not hold already, so there is nothing to offer. A type their view declares stays, written in their message or not.
 */
export function choiceValues(request: ExtensionRequest, sourceId: string, intent: AskIntent, role: string, values: Readonly<Record<string, string>>): Record<string, string> | undefined {
  const own = Object.fromEntries(Object.entries(values).filter(([name]) => name !== role && intent.parameters.includes(name)));
  if (tellableValues(intent, own, request.hiddenTypes?.(sourceId)) === undefined) return undefined;
  const told = toldValues(request, sourceId, intent, own);
  return Object.keys(own).every((name) => name in told) ? own : undefined;
}

/** Whether the person can see what a read is about, so may be asked to confirm it: nothing of its subject is left out. */
export function subjectSeen(request: ExtensionRequest, sourceId: string, intent: AskIntent | undefined, values: Readonly<Record<string, string>>): boolean {
  const told = toldValues(request, sourceId, intent, values);
  return Object.keys(values).every((name) => name in told || isPatternKey(intent, name));
}

type ReturnedRefs = { readonly nodes: readonly { readonly ref: object }[]; readonly edges: readonly { readonly ref: object }[] };

/** The keys of the view a turn goes on with: with a type hidden from the person, those that name an element the read returned. */
export function keysReadBack(request: ExtensionRequest, sourceId: string, keys: readonly string[], view: ElementRefs): string[] {
  if (request.hiddenTypes?.(sourceId) === undefined) return [...keys];
  const listsOf = (refs: ElementRefs): readonly (readonly object[])[] => [refs.entities, refs.edges, refs.aggregates, refs.derived];
  const returned = new Set(listsOf(view).flat().map((ref) => canonicalText(ref)));
  return keys.filter((key) => {
    const one = readViewKeys([key], sourceId);
    return one.ok && listsOf(one.refs).flat().some((ref) => returned.has(canonicalText(ref)));
  });
}

export async function readBackView(request: ExtensionRequest, sourceId: string, view: ElementRefs, read: ((refs: ElementRefs) => Promise<ReturnedRefs>) | undefined): Promise<ElementRefs> {
  if (request.hiddenTypes?.(sourceId) === undefined) return view;
  const returned = new Set<string>();
  if (read !== undefined) {
    for (const refs of chunksOf(view)) {
      const { nodes, edges } = await read(refs);
      for (const { ref } of [...nodes, ...edges]) returned.add(canonicalText(ref));
    }
  }
  const kept = <T>(refs: readonly T[]): T[] => refs.filter((ref) => returned.has(canonicalText(ref)));
  return { entities: kept(view.entities), edges: kept(view.edges), aggregates: kept(view.aggregates), derived: kept(view.derived) };
}
