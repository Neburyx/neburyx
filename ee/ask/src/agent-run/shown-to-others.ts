import { ASSISTANT_STEP_RUN_PREFIXES, type AgentCheckLimit, type AgentCheckNotDoneCode, type AgentCheckNotRunReason, type AgentCheckedListItem } from '@neburyx/contracts';

/**
 * Who reads a saved list: its saver sees every state and reason as stored; any other reader sees only those that tell nothing of the saver's access or of the amount of data the saver could reach, and a check of which a figure is withheld
 * from them is not listed at all.
 */
export type SavedListAudience = 'saver' | 'other';

/** The reasons of a check that did not run that another reader may see the check for: facts of the plan, or of the run's time. The reason itself is never shown to them. */
const NOT_RUN_SHOWN: ReadonlySet<AgentCheckNotRunReason> = new Set(['not-mapped', 'not-offered', 'no-anchor-parameter', 'invalid-definition', 'not-recorded', 'stopped', 'not-reached']);

/** What a partial check did not do that another reader may see: a deadline or a stop. Every other code tells of the saver's access (masked, refused, skipped) or of their data's size (pages, budget, cuts, confirmations). */
const NOT_DONE_SHOWN: ReadonlySet<AgentCheckNotDoneCode> = new Set(['deadline', 'stopped', 'call-stopped']);

/** The time codes of an analysis; `FAILURE_SHOWN` adds each with the prefix of each run of a two-run summary. */
const TIME_CODES = ['cancelled', 'deadline'];

/** The failure codes another reader may see: a stop in time, a setting the operator wrote, or an error of the tool itself. A size, a masked or refused read and empty or unreadable input are the saver's, and a code not named here is too. */
const FAILURE_SHOWN: ReadonlySet<string> = new Set([
  ...TIME_CODES,
  ...ASSISTANT_STEP_RUN_PREFIXES.flatMap((prefix) => TIME_CODES.map((code) => `${prefix}${code}`)),
  'unknown-algorithm',
  'invalid-settings',
  'invalid-projection',
  'invalid-limits',
  'limit-above-ceiling',
  'unexpected-error',
  'output-mismatch',
  'invalid-result',
  'unknown',
]);

/** The limits that end a run another reader may be told of; a reads, rows or record-size limit tells of the saver's data. */
const LIMIT_SHOWN: ReadonlySet<AgentCheckLimit> = new Set(['time', 'steps']);

/** Whether another reader may see this check, by its state and codes alone: every code it carries must be one they may see. */
export function isShownToOthers(item: AgentCheckedListItem): boolean {
  switch (item.state) {
    case 'completed':
      return true;
    case 'partial':
      return (item.notDone ?? []).every((code) => NOT_DONE_SHOWN.has(code));
    case 'failed':
      return item.failure !== undefined && FAILURE_SHOWN.has(item.failure);
    case 'not-run':
      // the patterns past the plan's own limit are a fact of the plan; any other limit is the saver's
      return item.reason !== undefined && (NOT_RUN_SHOWN.has(item.reason) || (item.reason === 'over-limit' && item.reasonClass === 'plan'));
    default: {
      const unknown: never = item.state;
      return unknown;
    }
  }
}

/** A check as another reader is shown it: a check that did not run without its reason. */
export function asShownToOthers(item: AgentCheckedListItem): AgentCheckedListItem {
  if (item.state !== 'not-run') return item;
  const { reason: _reason, reasonClass: _reasonClass, ...shown } = item;
  return shown;
}

/** Whether another reader may be told the limit that ended the run. */
export const isLimitShownToOthers = (limit: AgentCheckLimit): boolean => LIMIT_SHOWN.has(limit);
