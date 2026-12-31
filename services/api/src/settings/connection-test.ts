import { isTokenCount, type AdminAiConnectionTestResponse, type AiConnectionProbe, type AiConnectionReply, type AuditEvent, type TokenCount } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import type { AuditSink, Principal } from '../seams/seams.js';

export const ADMIN_AI_CONNECTION_TEST_URL = '/v1/admin/ai-data/connection-test';

interface ConnectionTestInput {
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
export async function testConnection({ probes, audit, beforeSend, principal, traceId, signal }: ConnectionTestInput): Promise<AdminAiConnectionTestResponse> {
  if (probes.length === 0) return { testedAt: null, outcomes: [] };
  const who = { actorId: principal.id, actorRole: principal.role, traceId };
  const store = (event: AuditEvent): Promise<void> =>
    audit.record(event).catch(() => {
      throw new AppError('AUDIT_UNAVAILABLE');
    });
  for (const { modelRef } of probes) await store({ ...who, action: 'ai.connection.test_attempted', result: 'success', detail: { connectionTest: { modelRef } } });
  await beforeSend();
  const called = await Promise.all(
    probes.map(async (probe) => {
      const from = performance.now();
      const reply = await probe.send(signal);
      return { probe, reply, durationMs: Math.round(performance.now() - from) };
    }),
  );
  const stored = await Promise.allSettled(
    called.map(({ probe, reply: { outcome, tokensIn, tokensOut }, durationMs }) =>
      store({ ...who, action: 'ai.connection.test', result: outcome === 'ok' ? 'success' : 'failed', detail: { connectionTest: { modelRef: probe.modelRef, outcome, durationMs, tokensIn: counted(tokensIn), tokensOut: counted(tokensOut) } } }),
    ),
  );
  if (stored.some(({ status }) => status === 'rejected')) throw new AppError('AUDIT_UNAVAILABLE');
  return { testedAt: new Date().toISOString(), outcomes: called.map(({ probe, reply }) => ({ model: probe.modelRef, features: [...probe.features], outcome: reply.outcome })) };
}
