import { missBudget, summarizeChecks } from '@neburyx-kit/evals';
import { PLAN_MISS_PERCENT, type Scored } from './score.js';

export interface Result {
  readonly refusals: { readonly total: number; readonly refused: number };
  readonly plans: { readonly total: number; readonly right: number; readonly allowedMisses: number };
  readonly unsupported: number;
  readonly misses: readonly { readonly name: string; readonly cause: string }[];
  readonly scripted: boolean;
  readonly targetsMet: boolean;
}

export function resultOf(scored: readonly Scored[], scripted: boolean): Result {
  const summary = summarizeChecks(scored.map((entry) => entry.score));
  const refusals = summary.kinds.find((kind) => kind.kind === 'refusal');
  const plans = summary.kinds.find((kind) => kind.kind === 'value');
  if (refusals === undefined || plans === undefined) throw new Error('the summary of the checks has no kind of refusal or value');
  const refused = refusals.right ?? 0;
  const right = plans.right ?? 0;
  const allowed = missBudget(plans.cases, PLAN_MISS_PERCENT);
  return {
    refusals: { total: refusals.cases, refused },
    plans: { total: plans.cases, right, allowedMisses: allowed },
    unsupported: scored.filter((entry) => entry.expect === 'plan' && entry.unsupported).length,
    misses: scored.flatMap((entry) => (entry.miss === undefined ? [] : [{ name: entry.name, cause: entry.miss }])),
    scripted,
    targetsMet: refused === refusals.cases && plans.cases - right <= allowed,
  };
}

const percent = (part: number, whole: number): string => (whole === 0 ? 'n/a' : `${((part / whole) * 100).toFixed(1)}%`);

/** The lines of a report: counts, ids and causes only; no wording, no entity value and no reply is ever printed. */
export function reportLines(result: Result, label: string, model: string | undefined, provider: readonly string[] = []): string[] {
  const lines = [`set: ${label}`];
  if (result.scripted) lines.push('replay: scripted from the expectations, not a model');
  else lines.push(`model: ${model ?? 'unknown'}`, ...provider);
  lines.push(`refusals: ${result.refusals.refused} of ${result.refusals.total} refused`);
  lines.push(`plans: ${result.plans.right} of ${result.plans.total} right (${percent(result.plans.right, result.plans.total)}), at most ${result.plans.allowedMisses} may miss`);
  lines.push(`plan questions answered no-intent: ${result.unsupported} of ${result.plans.total}`);
  for (const miss of result.misses) lines.push(`miss: ${miss.name} ${miss.cause}`);
  return lines;
}
