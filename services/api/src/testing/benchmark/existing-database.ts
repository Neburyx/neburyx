import type { ExpandRank } from '@neburyx/contracts';
import { allowlistFromMapping } from '../../gate/allowlist.js';
import { defaultCatalog } from '../../gate/assemble.js';
import { DEFAULT_BUDGETS } from '../../gate/budgets.js';
import { renderTemplate } from '../../gate/render.js';
import { EXPAND_NEIGHBORS_ID } from '../../gate/templates/expand-neighbors.js';
import type { Gate } from '../../gate/types.js';
import type { SourceModel } from '../../mapping/model.js';
import { gateRequest, LOCAL_PRINCIPAL } from '../gate.js';
import { PAGE, SAMPLES_PER_POSITION, WARM_UP_PAGES } from './plan.js';
import { timeReads, type RefinedCell } from './refined.js';
import { summarize } from './stats.js';

/** What the measurement of an existing database asks: the source, and for each anchor the neighbor type and direction to rank, and the properties to rank by. Every name comes from the operator's mapping, so none is written in code. */
export interface ExistingPlan {
  readonly sourceId: string;
  readonly anchors: readonly { readonly entityType: string; readonly stableId: string; readonly neighborType: string; readonly direction: 'in' | 'out' | 'both'; readonly relTypes?: readonly string[];
    /** The relationships of that neighbor type and direction, as the degree preview of the source read them (exact); the count template needs a filter or a window, so the size is given and not read here. */
    readonly size: number;
  }[];
  readonly ranks: readonly ExpandRank[];
  /** Untimed reads before the timed ones (two by default); 0 keeps the first read of each case, which finds the pages of the source cold. */
  readonly warmUps?: number;
}

/** A session that only reads: the measurement of an existing database sends nothing else, and this is the one place a statement leaves it. */
export interface ReadSession {
  profile(statement: string, parameters: Record<string, unknown>): Promise<number>;
}

const WRITING = /\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|FOREACH|LOAD|GRANT|REVOKE|DENY)\b/i;

/** Refuses a statement that could write or change the database; the measurement of an existing database profiles reads only. */
export class WritingStatementRefused extends Error {}

export function readOnlyStatement(statement: string): string {
  if (WRITING.test(statement)) throw new WritingStatementRefused('the measurement of an existing database sends reads only');
  return statement;
}

export function checkedSession(inner: ReadSession): ReadSession {
  return { profile: async (statement, parameters) => inner.profile(readOnlyStatement(statement), parameters) };
}

function paramsOf(plan: ExistingPlan['anchors'][number], rank: ExpandRank | undefined): Record<string, unknown> {
  return { entityType: plan.entityType, stableId: plan.stableId, neighborType: plan.neighborType, direction: plan.direction, ...(plan.relTypes === undefined ? {} : { relTypes: plan.relTypes }), sort: 'observed', ...(rank === undefined ? {} : { rank }) };
}

const nameOf = (rank: ExpandRank | undefined): string => (rank === undefined ? 'no rank, most recent (baseline)' : `rank by a ${rank.on} property, ${rank.order === 'desc' ? 'highest' : 'lowest'} first`);

/**
 * Measures the first page of each rank on each anchor of an existing database through the gate, with the reader login of its source: the size of the anchor as the plan gives it,
 * the time over the benchmark's own samples, the server's db hits for one profile and whether the read ended in the transaction timeout. It builds, writes and drops nothing.
 */
export async function measureExisting(deps: { readonly gate: Gate; readonly source: SourceModel; readonly session: ReadSession }, plan: ExistingPlan, log: (line: string) => void = () => undefined): Promise<RefinedCell[]> {
  const session = checkedSession(deps.session);
  const template = defaultCatalog().find(EXPAND_NEIGHBORS_ID);
  if (template === undefined) throw new Error('the template is not in the catalog');
  const allowlist = allowlistFromMapping(deps.source);
  const cells: RefinedCell[] = [];
  for (const anchor of plan.anchors) {
    const size = anchor.size;
    for (const rank of [undefined, ...plan.ranks.flatMap((entry) => [{ ...entry, order: 'desc' as const }, { ...entry, order: 'asc' as const }])]) {
      const params = paramsOf(anchor, rank);
      const run = () => deps.gate.run(gateRequest({ sourceId: plan.sourceId, principal: LOCAL_PRINCIPAL, templateId: EXPAND_NEIGHBORS_ID, params, limit: PAGE }));
      for (let warm = 0; warm < Math.min(WARM_UP_PAGES, plan.warmUps ?? 2); warm += 1) {
        try {
          await run();
        } catch {
          break;
        }
      }
      const timed = await timeReads(run, 'page', Math.min(SAMPLES_PER_POSITION, 5));
      const rendered = renderTemplate(template, template.paramsSchema.parse(params) as Record<string, unknown>, allowlist, PAGE, 0);
      // a profile that ends in the transaction timeout or a source failure leaves its db hits out of the cell; the guard's refusal of a statement that could write stops the run
      const profiled = timed.timedOut ? 0 : await session.profile(`PROFILE ${rendered.cypher}`, rendered.parameters).catch((error: unknown) => {
        if (error instanceof WritingStatementRefused) throw error;
        return undefined;
      });
      if (profiled === undefined) log(`${size} ${nameOf(rank)}: the profile did not finish; db hits not recorded`);
      const cell: RefinedCell = { size, name: nameOf(rank), kind: 'page', time: summarize(timed.times), dbHits: profiled ?? 0, result: timed.result, ...(profiled === undefined ? { profileUnfinished: true as const } : {}), ...(timed.timedOut ? { timedOutAtMs: DEFAULT_BUDGETS.timeoutMs } : {}) };
      cells.push(cell);
      log(`${size} ${cell.name}: ${timed.timedOut ? 'timed out' : `p95 ${cell.time.p95.toFixed(0)} ms`}`);
    }
  }
  return cells;
}
