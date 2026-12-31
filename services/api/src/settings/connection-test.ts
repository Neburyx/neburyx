import { isAuditLabel, isTokenCount, type AdminAiConnectionTestResponse, type AiConnectionProbe, type AiConnectionReply, type AuditEvent, type TokenCount } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import type { AuditSink, Principal } from '../seams/seams.js';

export const ADMIN_AI_CONNECTION_TEST_URL = '/v1/admin/ai-data/connection-test';

/** How long after a test that sent something ended the next one is refused. */
export const CONNECTION_TEST_WAIT_MS = 30_000;

export interface ConnectionTestSlot {
  /** Takes the slot, or refuses because a test is running or one ended too recently. */
  claim(): void;
  /** Frees the slot; the wait starts only after a test that sent something. */
  release(sent: boolean): void;
}

/** One test at a time in this API process, and a wait between two. */
export function createConnectionTestSlot(now: () => number = () => performance.now()): ConnectionTestSlot {
  let running = false;
  let until = 0;
  return {
    claim() {
      if (running) throw new AppError('CONFLICT', { reason: 'connection-test-running' });
      const left = until - now();
      if (left > 0) throw new AppError('CONFLICT', { reason: 'connection-test-too-soon', retryAfterMs: Math.ceil(left / 1_000) * 1_000 });
      running = true;
    },
    release(sent) {
      running = false;
      if (sent) until = now() + CONNECTION_TEST_WAIT_MS;
    },
  };
}

interface ConnectionTestInput {
  readonly slot: ConnectionTestSlot;
  readonly probes: readonly AiConnectionProbe[];
  /** The writer that stores an event before it returns. */
  readonly audit: AuditSink;
  /** Looks at the person again, as the last thing before anything is sent. */
  readonly beforeSend: () => Promise<void>;
  readonly principal: Principal;
  readonly traceId: string;
  readonly signal: AbortSignal;
}

const counted = (count: AiConnectionReply['tokensIn']): TokenCount | 'unknown' => (count !== 'unknown' && isTokenCount(count) ? count : 'unknown');

/** Calls each model once. An attempt is on record before anything is sent, and a result before anything is answered. */
export async function testConnection({ slot, ...input }: ConnectionTestInput): Promise<AdminAiConnectionTestResponse> {
  if (input.probes.length === 0) return { testedAt: null, outcomes: [] };
  slot.claim();
  let sent = false;
  try {
    return await recorded(input, () => {
      sent = true;
    });
  } finally {
    slot.release(sent);
  }
}

async function recorded({ probes, audit, beforeSend, principal, traceId, signal }: Omit<ConnectionTestInput, 'slot'>, onSent: () => void): Promise<AdminAiConnectionTestResponse> {
  const who = { actorId: principal.id, actorRole: principal.role, traceId };
  const store = (event: AuditEvent): Promise<void> =>
    audit.record(event).catch(() => {
      throw new AppError('AUDIT_UNAVAILABLE');
    });
  // a name no event can carry is not called: the rest are tested, and its feature says why
  const recordable = probes.filter(({ modelRef }) => isAuditLabel(modelRef));
  for (const { modelRef } of recordable) await store({ ...who, action: 'ai.connection.test_attempted', result: 'success', detail: { connectionTest: { modelRef } } });
  await beforeSend();
  const called = await Promise.all(
    recordable.map(async (probe) => {
      const from = performance.now();
      // a probe that throws must not leave the others running behind a freed slot
      const reply = await probe.send(signal).catch((): AiConnectionReply => ({ outcome: 'provider-error', tokensIn: 'unknown', tokensOut: 'unknown', sent: true }));
      if (reply.sent) onSent();
      return { probe, reply, durationMs: Math.round(performance.now() - from) };
    }),
  );
  const stored = await Promise.allSettled(
    called.map(({ probe, reply: { outcome, tokensIn, tokensOut }, durationMs }) =>
      store({ ...who, action: 'ai.connection.test', result: outcome === 'ok' ? 'success' : 'failed', detail: { connectionTest: { modelRef: probe.modelRef, outcome, durationMs, tokensIn: counted(tokensIn), tokensOut: counted(tokensOut) } } }),
    ),
  );
  if (stored.some(({ status }) => status === 'rejected')) throw new AppError('AUDIT_UNAVAILABLE');
  const ended = new Map(called.map(({ probe, reply }) => [probe.modelRef, reply.outcome]));
  return { testedAt: called.length === 0 ? null : new Date().toISOString(), outcomes: probes.map(({ modelRef, features }) => ({ model: modelRef, features: [...features], outcome: ended.get(modelRef) ?? 'name-not-recordable' })) };
}
