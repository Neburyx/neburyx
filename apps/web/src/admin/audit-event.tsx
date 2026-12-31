import type { AdminAuditEvent } from '@neburyx/contracts';

export function ResultPill({ result }: { readonly result: AdminAuditEvent['result'] }) {
  return <span className={`pill audit-result audit-result-${result}`}>{result}</span>;
}

export const resourceName = (resource: AdminAuditEvent['resource']): string => (resource === null ? '–' : resource.ref === null ? resource.type : `${resource.type} ${resource.ref}`);
