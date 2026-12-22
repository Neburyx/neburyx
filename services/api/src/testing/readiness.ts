import type { ReadyChecks } from '@neburyx/contracts';
import type { ReadinessReport } from '../health/readiness.js';

/** The report of a probe that found the database and the migrations as given and the audit store taking events with its three months ahead. */
export function readinessReport(checks: Pick<ReadyChecks, 'database' | 'migrations'>, auditAppend: ReadyChecks['auditAppend'] = 'ok'): ReadinessReport {
  const known = checks.database === 'ok' && auditAppend !== 'unknown';
  return {
    checks: { ...checks, auditAppend },
    auditPartitions: known ? { usable: 3, status: 'ok' } : { usable: null, status: 'unknown' },
    auditRetention: { status: 'unknown', blockedMonths: null },
  };
}
