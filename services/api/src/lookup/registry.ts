import { createHash } from 'node:crypto';
import type { LookupDestination } from '@neburyx/contracts';
import type { SourceModel } from '../mapping/model.js';
import { declaredProperties } from '../mapping/projection.js';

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
  /**
   * What a user may see of the destinations for one source, as their view of it declares: only the fields whose entity type and property that view names are told, and a destination with none left is not listed. Never a URL path, query,
   * credential or property name.
   */
  readonly summaries: (source: SourceModel) => readonly LookupDestination[];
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
  const summaries = (source: SourceModel): readonly LookupDestination[] => {
    const declared = new Map(source.entities.map((entity) => [entity.type, declaredProperties(entity)]));
    return destinations.flatMap((destination) => {
      const fields = destination.fields.filter((field) => declared.get(field.entityType)?.has(field.property) === true);
      if (fields.length === 0) return [];
      const entityTypes = unique(fields.map((field) => field.entityType));
      return [
        {
          id: destination.id,
          label: destination.label,
          host: destination.host,
          kind: destination.kind,
          internalNetwork: destination.allowPrivateAddress,
          entityTypes,
          parameterNames: unique(fields.map((field) => field.parameter)),
          fieldsByType: entityTypes.map((entityType) => ({ entityType, parameterNames: unique(fields.filter((field) => field.entityType === entityType).map((field) => field.parameter)) })),
        },
      ];
    });
  };
  return Object.freeze({ configured: destinations.length > 0, destinations: () => destinations, get: (id: string) => byId.get(id), summaries });
}

export const EMPTY_LOOKUP: LookupRegistry = createLookupRegistry([]);
