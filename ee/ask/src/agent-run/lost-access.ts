import type { AuditEvent, ExtensionRequest } from '@neburyx/contracts';

/**
 * For a stored read that is about to say it cannot be shown, or to show less: queues `denied` when the person may no longer read the source, or, for a record made with values, may no longer read it without the mask.
 * A check that throws is a fault and no decision about the person: a refused read is recorded `failed`, one that is `stillShown` not at all. The answer is the same whether or not the event can be written.
 */
export async function recordLostAccess(
  request: Pick<ExtensionRequest, 'audit' | 'principalId' | 'principalRole' | 'traceId' | 'sourceReadable' | 'mayReveal'>,
  sourceId: string,
  event: Pick<AuditEvent, 'action' | 'investigationId' | 'resourceType' | 'resourceRef'>,
  { madeMasked = true, stillShown = false }: { readonly madeMasked?: boolean; readonly stillShown?: boolean } = {},
): Promise<void> {
  let result: AuditEvent['result'];
  try {
    const kept = (await request.sourceReadable?.(sourceId)) !== false && (madeMasked || (await request.mayReveal?.(sourceId)) !== false);
    if (kept) return;
    result = 'denied';
  } catch {
    if (stillShown) return;
    result = 'failed';
  }
  const recorded: AuditEvent = { actorId: request.principalId, actorRole: request.principalRole, result, sourceId, traceId: request.traceId, ...event };
  await request.audit.record(recorded).catch(() => request.audit.failed?.(recorded));
}
