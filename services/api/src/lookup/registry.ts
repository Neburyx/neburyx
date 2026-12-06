import { createHash } from 'node:crypto';
import type { LookupDestination } from '@neburyx/contracts';

export interface LookupField {
  readonly entityType: string;
  readonly property: string;
  readonly parameter: string;
}

export interface LookupDestinationConfig {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly host: string;
  readonly kind: string;
  readonly fields: readonly LookupField[];
  readonly timeoutMs: number;
  readonly maxResultBytes: number;
  readonly credentialEnv?: string;
  readonly allowPrivateAddress: boolean;
  /** The SHA-256 of what the destination is: its URL, fields, credential reference, limits and the private-address flag. An approval binds it, so a changed entry invalidates every open approval. */
  readonly digest: string;
}

export interface LookupRegistry {
  readonly configured: boolean;
  readonly destinations: () => readonly LookupDestinationConfig[];
  readonly get: (id: string) => LookupDestinationConfig | undefined;
  /** What a user may see of the destinations: never a URL path, query, credential or property name. */
  readonly summaries: () => readonly LookupDestination[];
}

type Entry = Omit<LookupDestinationConfig, 'digest'>;

function digestOf(entry: Entry): string {
  const canonical = JSON.stringify({
    url: entry.url,
    fields: entry.fields.map((field) => [field.entityType, field.property, field.parameter]),
    credentialEnv: entry.credentialEnv ?? null,
    timeoutMs: entry.timeoutMs,
    maxResultBytes: entry.maxResultBytes,
    allowPrivateAddress: entry.allowPrivateAddress,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

const unique = (values: readonly string[]): string[] => [...new Set(values)];

export function createLookupRegistry(entries: readonly Entry[]): LookupRegistry {
  const destinations: readonly LookupDestinationConfig[] = Object.freeze(entries.map((entry) => Object.freeze({ ...entry, fields: Object.freeze([...entry.fields]), digest: digestOf(entry) })));
  const byId = new Map(destinations.map((destination) => [destination.id, destination]));
  const summaries: readonly LookupDestination[] = Object.freeze(
    destinations.map((destination) => ({
      id: destination.id,
      label: destination.label,
      host: destination.host,
      kind: destination.kind,
      internalNetwork: destination.allowPrivateAddress,
      entityTypes: unique(destination.fields.map((field) => field.entityType)),
      parameterNames: unique(destination.fields.map((field) => field.parameter)),
      fieldsByType: unique(destination.fields.map((field) => field.entityType)).map((entityType) => ({ entityType, parameterNames: unique(destination.fields.filter((field) => field.entityType === entityType).map((field) => field.parameter)) })),
    })),
  );
  return Object.freeze({ configured: destinations.length > 0, destinations: () => destinations, get: (id: string) => byId.get(id), summaries: () => summaries });
}

export const EMPTY_LOOKUP: LookupRegistry = createLookupRegistry([]);
