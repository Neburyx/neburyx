import { createHash } from 'node:crypto';
import type { GraphNode } from '@neburyx/contracts';
import { canonicalJson } from '../gate/cursor/binding.js';
import type { LookupDestinationConfig } from './registry.js';

interface PayloadEntry {
  readonly parameter: string;
  readonly value: string;
}

export interface BuiltPayload {
  /** What would be sent, in the order the destination lists its fields. */
  readonly entries: readonly PayloadEntry[];
  /** The parameter names of the listed fields that are not sent; one reason covers all of them, so the list says nothing of why. */
  readonly notSent: readonly string[];
  /** The canonical bytes of the request body: the destination's kind and the parameters, keys in order, no spacing. These exact bytes are what is hashed and what is sent. */
  readonly body: string;
  /** SHA-256 of `body`, 64 lowercase hex characters. */
  readonly hash: string;
}

/** A value the viewer sees as text a person can use: a masked value, a partly masked one (it starts with the mask character) or an empty one is not. */
function sendableText(property: GraphNode['properties'][number] | undefined): string | undefined {
  if (property === undefined || property.masked || property.value === undefined || property.value === null) return undefined;
  const { value } = property;
  const text = typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;
  if (text === undefined || text.trim() === '' || text.startsWith('*')) return undefined;
  return text;
}

const hashOf = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** The payload of one destination for one node as the viewer may see it: only the fields the destination lists for the node's entity type, and only those that carry a usable value. */
export function buildPayload(destination: LookupDestinationConfig, node: GraphNode): BuiltPayload {
  const entries: PayloadEntry[] = [];
  const notSent: string[] = [];
  for (const field of destination.fields) {
    if (field.entityType !== node.ref.entityType) continue;
    const value = sendableText(node.properties.find((property) => property.key === field.property));
    if (value === undefined) notSent.push(field.parameter);
    else entries.push({ parameter: field.parameter, value });
  }
  const body = canonicalJson({ kind: destination.kind, parameters: Object.fromEntries(entries.map((entry) => [entry.parameter, entry.value])) });
  return { entries, notSent, body, hash: hashOf(body) };
}
