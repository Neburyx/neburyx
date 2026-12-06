import type { Coverage } from '@neburyx-kit/contracts';
import { ExtensionRefusal, type AuditSink } from '@neburyx/contracts';

/**
 * The coverage records of the turn's reads that found nothing and of its analyses, in one namespace for every starter tool: one key (`c` and digits) for each, so two records never share a key. A record is kept at once (`record`) or staged under its key and kept
 * only when its step's event is stored (`stage`); a turn with no durable audit writer stores nothing and gives no answer.
 */
export function createCoverageStore(durable: () => AuditSink | undefined) {
  const records: { readonly key: string; readonly coverage: Coverage }[] = [];
  let issued = 0;
  const reserve = (): string => {
    if (durable() === undefined) throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    issued += 1;
    return `c${issued}`;
  };
  const record = (coverage: Coverage): string => {
    const key = reserve();
    records.push({ key, coverage });
    return key;
  };
  const stage = (coverage: Coverage): { readonly key: string; readonly publish: () => void } => {
    const key = reserve();
    let published = false;
    return {
      key,
      publish: () => {
        if (published) return;
        published = true;
        records.push({ key, coverage });
      },
    };
  };
  return { record, stage, records: (): readonly (typeof records)[number][] => [...records] };
}
