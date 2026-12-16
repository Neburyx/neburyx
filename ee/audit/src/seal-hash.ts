import { createHash } from 'node:crypto';

const HASH_BYTES = 32;
const MAX_EVENT_COUNT = 2_147_483_647;
const MICROS_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const LINE_FEED = '\n';

/** The previous hash of the first seal: no seal came before it. */
export const GENESIS_PREV_SEAL_HASH: Buffer = Buffer.alloc(HASH_BYTES);

export type SealHashField = 'at' | 'prevSealHash' | 'eventsHash' | 'seq' | 'eventCount' | 'windowStartMicros' | 'windowEndMicros';

/** An input that cannot be hashed. It names the field and never holds the value. */
export class SealHashError extends Error {
  readonly field: SealHashField;

  constructor(field: SealHashField) {
    super(`the seal input is invalid: ${field}`);
    this.field = field;
  }
}

/** An audit event as the database gives it: `at` as UTC text to the microsecond and `detail` as the text of the stored jsonb, so no precision is lost on the way. */
export interface SealableEvent {
  readonly id: string;
  readonly at: string;
  readonly actorId: string;
  readonly actorRole: string | null;
  readonly action: string;
  readonly result: string;
  readonly sourceId: string | null;
  readonly investigationId: string | null;
  readonly resourceType: string | null;
  readonly resourceRef: string | null;
  readonly traceId: string;
  readonly detail: string | null;
}

export interface SealHashInput {
  readonly prevSealHash: Buffer;
  readonly seq: bigint;
  readonly windowStartMicros: bigint;
  readonly windowEndMicros: bigint;
  readonly eventCount: number;
  readonly eventsHash: Buffer;
}

export function serializeEvent(event: SealableEvent): string {
  if (!MICROS_AT_PATTERN.test(event.at)) {
    throw new SealHashError('at');
  }
  return JSON.stringify([
    event.id,
    event.at,
    event.actorId,
    event.actorRole,
    event.action,
    event.result,
    event.sourceId,
    event.investigationId,
    event.resourceType,
    event.resourceRef,
    event.traceId,
    event.detail,
  ]);
}

export interface EventsHasher {
  add(line: string): void;
  digest(): Buffer;
}

/** Hashes the lines as they arrive, so a window is never held whole in memory. */
export function createEventsHasher(): EventsHasher {
  const hash = createHash('sha256');
  return {
    add: (line) => {
      hash.update(line);
      hash.update(LINE_FEED);
    },
    digest: () => hash.digest(),
  };
}

export function eventsHash(lines: Iterable<string>): Buffer {
  const hasher = createEventsHasher();
  for (const line of lines) {
    hasher.add(line);
  }
  return hasher.digest();
}

function checkHash(field: 'prevSealHash' | 'eventsHash', value: Buffer): void {
  if (value.length !== HASH_BYTES) {
    throw new SealHashError(field);
  }
}

function bigEndian(value: bigint, bytes: 4 | 8): Buffer {
  const buffer = Buffer.alloc(bytes);
  if (bytes === 8) {
    buffer.writeBigInt64BE(value);
  } else {
    buffer.writeInt32BE(Number(value));
  }
  return buffer;
}

/** SHA-256 over the previous hash, seq, the window bounds, the event count and the events hash, joined in that order. */
export function sealHash(input: SealHashInput): Buffer {
  checkHash('prevSealHash', input.prevSealHash);
  checkHash('eventsHash', input.eventsHash);
  if (input.seq < 1n) {
    throw new SealHashError('seq');
  }
  if (!Number.isInteger(input.eventCount) || input.eventCount < 0 || input.eventCount > MAX_EVENT_COUNT) {
    throw new SealHashError('eventCount');
  }
  if (input.windowStartMicros < 0n) {
    throw new SealHashError('windowStartMicros');
  }
  if (input.windowEndMicros <= input.windowStartMicros) {
    throw new SealHashError('windowEndMicros');
  }
  return createHash('sha256')
    .update(input.prevSealHash)
    .update(bigEndian(input.seq, 8))
    .update(bigEndian(input.windowStartMicros, 8))
    .update(bigEndian(input.windowEndMicros, 8))
    .update(bigEndian(BigInt(input.eventCount), 4))
    .update(input.eventsHash)
    .digest();
}
