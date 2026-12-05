import type { Coverage } from '@neburyx-kit/contracts';
import { ExtensionRefusal, type AuditSink } from '@neburyx/contracts';

/**
 * The coverage records of the turn's reads that found nothing, in one namespace for every starter tool: one key (`c` and digits) for each, so an empty search and an empty expansion never cite the same key. A turn with
 * no durable audit writer stores nothing and gives no answer.
 */
export function createCoverageStore(durable: () => AuditSink | undefined) {
  const records: { readonly key: string; readonly coverage: Coverage }[] = [];
  const record = (coverage: Coverage): string => {
    if (durable() === undefined) throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    const key = `c${records.length + 1}`;
    records.push({ key, coverage });
    return key;
  };
  return { record, records: (): readonly (typeof records)[number][] => [...records] };
}
