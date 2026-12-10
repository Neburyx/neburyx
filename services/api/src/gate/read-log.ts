import { createHash } from 'node:crypto';
import { AppError } from '../errors.js';
import type { ReadContext } from './executor.js';
import type { Template } from './types.js';

/** The most reads one log holds: above the most a view within the three export limits can make. */
export const READ_LOG_CAP = 1000;

export const REDACTED_PARAMETER = '[redacted]';

/** One read that returned, as a pack's query history holds it. The statement text never leaves the gate: the entry has the template's id, its version and the hash of its text. */
export interface ReadLogEntry {
  readonly templateId: string;
  readonly templateVersion: string;
  /** SHA-256 in hex of the template's statement text as the catalog holds it, UTF-8, before any parameter is bound. */
  readonly templateSha256: string;
  /** The parameters of the request as the caller sent them (a keyed type's reference is its token, never its value), with a value that may not be shown replaced by `[redacted]`. */
  readonly params: unknown;
  /** UTC, with milliseconds. */
  readonly completedAt: string;
  readonly partial: boolean;
  readonly readContext?: ReadContext;
  /** The policy version and the identity of the source the read was judged and run under; set only on an entry of a log. */
  readonly policyVersion?: string;
  readonly sourceIdentityHash?: string;
}

/** Raised when a read returns to a log that is full. */
export class ReadLogFull extends AppError {
  constructor() {
    super('INTERNAL_ERROR');
    this.name = 'ReadLogFull';
  }
}

/** An opt-in list of the reads the gate made for one request, in the order they returned. A read that fails, is refused or is cancelled has no entry; the gate's own index and schema reads are not given the log. */
export interface ReadLog {
  entries(): readonly ReadLogEntry[];
  /** True once the log holds its cap: the next read to return is refused. */
  full(): boolean;
  record(entry: ReadLogEntry): void;
}

export function createReadLog(cap = READ_LOG_CAP): ReadLog {
  const held: ReadLogEntry[] = [];
  return {
    entries: () => [...held],
    full: () => held.length >= cap,
    record: (entry) => {
      if (held.length >= cap) throw new ReadLogFull();
      held.push(entry);
    },
  };
}

export const templateSha256Of = (template: Template): string => createHash('sha256').update(template.cypher, 'utf8').digest('hex');

/** The keys whose strings are names of the mapping (a source, an entity type, a relationship type, a rule), never a value: they stay in the history of a read whatever else is redacted. */
const NAME_KEYS: ReadonlySet<string> = new Set(['sourceId', 'entityType', 'type', 'ruleId', 'from', 'to']);

/**
 * The parameters of a read as its log holds them: a string longer than the source's value limit is `[redacted]`; and for a template that searches or filters by property values (it declares the
 * properties it uses), every string is except the names of the mapping (source, entity type, relationship type, rule), since such a value may be a mapped personal-data value. Reads by reference carry stable
 * IDs, or tokens for a keyed entity type.
 */
export function redactedParams(params: unknown, maxValueBytes: number, used: boolean): unknown {
  const walk = (value: unknown, name: boolean): unknown => {
    if (typeof value === 'string') return (used && !name) || Buffer.byteLength(value, 'utf8') > maxValueBytes ? REDACTED_PARAMETER : value;
    if (Array.isArray(value)) return value.map((member) => walk(member, false));
    if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, walk(member, NAME_KEYS.has(key))]));
    return value;
  };
  return walk(params, false);
}
