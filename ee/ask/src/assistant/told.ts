import type { AskIntent, ExtensionRequest } from '@neburyx/contracts';
import { roleEntityType } from './clarification.js';
import { tellableValues, typeParametersOf } from './permitted-folder.js';

/*
 * The model writes the values of a read, so a line about the read tells one only when the person holds it already: it stands in their message, or it is an element of the view, of the thread or of
 * a read the gate gave in this turn.
 */

interface Held {
  message: string;
  readonly elements: Map<string, { readonly sourceId: string; readonly entityType: string }[]>;
}

const requests = new WeakMap<ExtensionRequest, Held>();

function heldBy(request: ExtensionRequest): Held {
  let found = requests.get(request);
  if (found === undefined) {
    found = { message: '', elements: new Map() };
    requests.set(request, found);
  }
  return found;
}

/** A copy of a request holds what the request holds. */
export function shareHeld(from: ExtensionRequest, to: ExtensionRequest): void {
  requests.set(to, heldBy(from));
}

export function holdMessage(request: ExtensionRequest, message: string): void {
  heldBy(request).message = message;
}

/** Holds every element of what the view, the thread or the gate gave: whatever names a source, a type and an id. */
export function holdElements(request: ExtensionRequest, given: unknown): void {
  if (typeof given !== 'object' || given === null) return;
  const { sourceId, entityType, stableId } = given as Record<string, unknown>;
  if (typeof sourceId === 'string' && typeof entityType === 'string' && typeof stableId === 'string') {
    const { elements } = heldBy(request);
    elements.set(stableId, [...(elements.get(stableId) ?? []), { sourceId, entityType }]);
    return;
  }
  for (const value of Object.values(given)) holdElements(request, value);
}

/** A saved pattern is named by the product under this key; a question type may declare an input of the same name, which is a value like any other. */
const isPatternKey = (intent: AskIntent | undefined, name: string): boolean => name === 'pattern' && intent?.parameters.includes(name) !== true;

/** The values a line may tell: the others are left out. A saved pattern's key is no part of a subject and stays. */
export function toldValues(request: ExtensionRequest, intent: AskIntent | undefined, values: Readonly<Record<string, string>>): Record<string, string> {
  const { message, elements } = heldBy(request);
  return Object.fromEntries(
    Object.entries(values).filter(([name, value]) => {
      if (isPatternKey(intent, name) || message.includes(value)) return true;
      const placed = intent === undefined ? undefined : roleEntityType(intent, name);
      const entityType = placed?.startsWith('$') === true ? values[placed.slice(1)] : placed;
      return (elements.get(value) ?? []).some((held) => (entityType === undefined || held.entityType === entityType) && request.hiddenTypes?.(held.sourceId)?.shown.entityTypes.includes(held.entityType) !== false);
    }),
  );
}

/** Of the elements the parameters of a read name, those the person has already; the others are made of values the model wrote. */
export function heldBindings<T extends { readonly role: string; readonly ref: { readonly stableId: string } }>(request: ExtensionRequest, intent: AskIntent | undefined, bindings: readonly T[]): T[] {
  return bindings.filter(({ role, ref }) => role in toldValues(request, intent, { [role]: ref.stableId }));
}

/**
 * The values of a clarification that each choice sends back to the person, beside the role that is asked for: the intent's own inputs. Undefined when one of them names a type the person does not see, or
 * is an id or a text they do not hold already, so there is nothing to offer. A type they see stays, written in their message or not.
 */
export function choiceValues(request: ExtensionRequest, sourceId: string, intent: AskIntent, role: string, values: Readonly<Record<string, string>>): Record<string, string> | undefined {
  const own = Object.fromEntries(Object.entries(values).filter(([name]) => name !== role && intent.parameters.includes(name)));
  if (tellableValues(intent, own, request.hiddenTypes?.(sourceId)) === undefined) return undefined;
  const told = toldValues(request, intent, own);
  const types = typeParametersOf(intent);
  return Object.keys(own).every((name) => types.has(name) || name in told) ? own : undefined;
}

/** Whether the person can see what a read is about, so may be asked to confirm it: no element or text of its subject is left out. The name of a type alone is no subject. */
export function subjectSeen(request: ExtensionRequest, intent: AskIntent | undefined, values: Readonly<Record<string, string>>): boolean {
  const told = toldValues(request, intent, values);
  const types = intent === undefined ? new Set<string>() : typeParametersOf(intent);
  const subject = Object.keys(values).filter((name) => !isPatternKey(intent, name));
  return subject.every((name) => name in told || types.has(name)) && (subject.length === 0 || subject.some((name) => name in told));
}
