import { agentCheckedListResponseSchema, agentPlanResponseSchema, agentRunResultResponseSchema, assistantStepAuditDetailSchema, type ExtensionRequest } from '@neburyx/contracts';
import type { AgentRunDeps, RunPlan } from '@neburyx/ee-ask';
import { createHostDispatch, findPathsOperation, findPathsTool, type HostTool } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import { packRig, STEP_ACTION, type PackRig, type RunsOf } from '../testing/agent-pack-rig.js';
import { PACKS } from '../testing/pack-fixtures.js';

/** The path tool agent mode would be offered: its name and the gate operation it runs. */
const PATH_TOOL = 'find_paths';
const PATH_OPERATION = 'find_paths_between';

/** A dispatch the host can hold tools on: the run's own, as the extension builds it. */
interface Holding {
  addTool(tool: HostTool): boolean;
  offers(): readonly { readonly name: string }[];
}
const holds = (dispatch: object): dispatch is Holding => 'addTool' in dispatch && 'offers' in dispatch;

/** The path tool as it is built when it ships, over its own registered operation: held by the run's dispatch, never called by the plan. */
function pathTool(sourceId: string, relationshipTypes: readonly string[]): HostTool {
  const starter = findPathsTool({ sourceId, relationshipTypes, limits: { maxHops: 4, maxPaths: 25 }, record: () => 'c1' });
  const builder = createHostDispatch({
    request: { principalId: 'p', principalRole: 'investigator', previewOn: true, traceId: 't', signal: new AbortController().signal } as unknown as ExtensionRequest,
    scope: { sourceId, investigationId: 'inv', mask: false },
    durable: () => undefined,
    ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 },
    limits: {
      steps: { setting: 'STEPS', max: 12 },
      pages: { setting: 'PAGES', max: 20 },
      references: { setting: 'REFERENCES', max: 100 },
      concurrentReads: { setting: 'CONCURRENT', max: 2 },
      hops: { setting: 'HOPS', max: 4 },
      rows: { setting: 'ROWS' },
    },
    operations: [findPathsOperation(relationshipTypes)],
    bindings: { [PATH_TOOL]: { operation: PATH_OPERATION } },
  });
  const implementation = builder.readTool(starter.spec);
  if (implementation === undefined) throw new Error('the path tool was not built');
  return { implementation: starter.wrap(implementation), kind: 'read', operation: starter.operation, rowsAtMost: starter.rowsAtMost };
}

/** Composes each run's dispatch with the path tool added, and keeps the names each one offered. */
const withPathTool =
  (relationshipTypes: () => readonly string[], offered: string[][]) =>
  (deps: AgentRunDeps): void => {
    const create = deps.createDispatch;
    Object.assign(deps, {
      createDispatch: (context: Parameters<AgentRunDeps['createDispatch']>[0]) => {
        const dispatch = create(context);
        if (!holds(dispatch) || !dispatch.addTool(pathTool(context.scope.sourceId, relationshipTypes()))) throw new Error('the path tool was not held');
        offered.push(dispatch.offers().map((offer) => offer.name));
        return dispatch;
      },
    });
  };

/** Every run starts with one step that names the path tool before the plan's own steps. */
const withPlantedPathStep = (_deps: AgentRunDeps, runs: RunsOf): void => {
  const start = runs.start;
  const planted =
    (plan: RunPlan): RunPlan =>
    async (run) => {
      await run.step('read-selection', { callId: 'planted-path', name: PATH_TOOL, args: {} });
      return plan(run);
    };
  Object.assign(runs, { start: (input: Parameters<RunsOf['start']>[0]) => start({ ...input, plan: planted(input.plan) }) });
};

/** The run's leads and checked list, with nothing that names the run itself. */
async function outcomeOf(rig: PackRig, runId: string) {
  const result = agentRunResultResponseSchema.parse((await rig.result(runId)).json());
  const list = agentCheckedListResponseSchema.parse((await rig.app.app.inject({ url: `${rig.url}/${runId}/checked-list` })).json());
  return { leads: result.leads, checks: list.items, counts: list.counts, runState: list.runState };
}

const stepsOf = (rig: PackRig, runId: string) =>
  rig
    .events(runId)
    .filter((event) => event.action === STEP_ACTION)
    .map((event) => assistantStepAuditDetailSchema.parse((event.detail as { step?: unknown }).step));

describe('the plan agent mode runs', () => {
  it('names no path step', async () => {
    const [pack] = PACKS;
    const rig = await packRig(pack);
    const plan = agentPlanResponseSchema.parse((await rig.app.app.inject({ url: '/v1/agent/plan' })).json());
    expect(plan.steps.length).toBeGreaterThan(0);
    expect(plan.steps.filter((step) => /path/.test(step.key))).toEqual([]);
    await rig.stop();
  });
});

describe.each(PACKS.map((pack) => [pack] as const))('a fixed run with the path tool absent from the registry, on the %s pack (failure cases first)', (pack) => {
  it('reports a planted step that names the path tool as not offered, with its step event, and still ends, never with it completed', async () => {
    const rig = await packRig(pack, {}, undefined, withPlantedPathStep);
    const runId = await rig.begin();
    expect((await rig.ended(runId)).state).toBe('finished');
    // the planted call is the run's first: refused as not offered, and its event and entry name no tool the run was not offered
    const [first] = stepsOf(rig, runId);
    const [entry] = rig.store.rows.get(runId)?.entries ?? [];
    expect(first).toMatchObject({ tool: 'unknown', outcome: 'not-offered', dispatchId: 'none' });
    expect(entry).toMatchObject({ stepId: first?.stepId, stepKey: 'read-selection', tool: 'unknown', outcome: 'not-offered', references: [] });
    expect(JSON.stringify([stepsOf(rig, runId), rig.store.rows.get(runId)?.entries])).not.toContain(PATH_TOOL);
    expect(rig.model.calls()).toBe(0);
    await rig.stop();
  });

  it('finishes with ranked leads that each cite elements, a checked list with no failed check, and no model call', async () => {
    const rig = await packRig(pack);
    const runId = await rig.begin();
    const status = await rig.ended(runId);
    expect(status.state).toBe('finished');
    expect(status.usage.modelCalls).toBe(0);
    expect(rig.model.calls()).toBe(0);
    const { leads, checks, counts, runState } = await outcomeOf(rig, runId);
    expect(runState).toBe('finished');
    expect(leads.length).toBeGreaterThan(0);
    for (const lead of leads) expect(lead.references.length).toBeGreaterThan(0);
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.filter((check) => check.state === 'failed')).toEqual([]);
    expect(counts.failed).toBeUndefined();
    expect(stepsOf(rig, runId).map((step) => step.tool)).not.toContain(PATH_TOOL);
    await rig.stop();
  });

  it('gives the same leads and checked list with the path tool present, which the plan never calls', async () => {
    const absent = await packRig(pack);
    const absentRun = await absent.begin();
    await absent.ended(absentRun);
    const without = await outcomeOf(absent, absentRun);
    await absent.stop();

    const offered: string[][] = [];
    let types: readonly string[] = [];
    const present = await packRig(
      pack,
      {},
      undefined,
      withPathTool(() => types, offered),
    );
    types = present.source.relationships.map((relationship) => relationship.type);
    const presentRun = await present.begin();
    await present.ended(presentRun);
    expect(offered).toHaveLength(1);
    expect(offered[0]).toContain(PATH_TOOL);
    expect(await outcomeOf(present, presentRun)).toEqual(without);
    expect(stepsOf(present, presentRun).map((step) => step.tool)).not.toContain(PATH_TOOL);
    await present.stop();
  });
});
