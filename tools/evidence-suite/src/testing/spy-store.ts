import type { EvidencePackStore } from '@neburyx/contracts';

/** A store that counts the calls that reach it, by method name. */
export function spyOver(inner: EvidencePackStore): { readonly store: EvidencePackStore; readonly calls: string[] } {
  const calls: string[] = [];
  const spy = <T extends (...args: never[]) => unknown>(name: string, method: T): T => ((...args: never[]) => { calls.push(name); return method(...args); }) as T;
  return {
    calls,
    store: {
      availability: () => inner.availability(),
      append: spy('append', inner.append.bind(inner)),
      read: spy('read', inner.read.bind(inner)),
      readRecord: spy('readRecord', inner.readRecord.bind(inner)),
      list: spy('list', inner.list.bind(inner)),
      recordFinding: spy('recordFinding', inner.recordFinding.bind(inner)),
      findings: spy('findings', inner.findings.bind(inner)),
    },
  };
}
