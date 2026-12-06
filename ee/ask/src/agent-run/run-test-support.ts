import type { RunAuditReader } from './audit-reader.js';
import type { AgentRunStore } from './run-store.js';

/** A reader of a run's events for a test that does not exercise the audit: it reports the steps the run's own row counts, as a durable audit that agrees with the row would. */
export const rowEvidence =
  (store: AgentRunStore): RunAuditReader =>
  async (runId) => {
    const row = await store.get(runId);
    return { started: row === undefined ? undefined : { atMs: row.startedAtMs }, closed: undefined, steps: row?.usage.steps ?? 0, refusedSteps: row?.usage.refusedSteps ?? 0, duplicateSteps: 0 };
  };
