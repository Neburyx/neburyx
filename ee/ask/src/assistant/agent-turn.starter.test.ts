import { readFileSync } from 'node:fs';
import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { ExtensionRefusal, parseAuditDetail, type AuditEvent } from '@neburyx/contracts';
import { STEP_ACTION, type AgentRun } from '@neburyx/ee-assistant-agent';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, V, answerOf, ok, rig, type RigOptions } from '../testing/assistant-rig.js';
import { standInTool, starterOffer } from '../testing/starter-stand-in.js';

afterAll(removeAskFolders);

const VIEW = ok('{"route":"view"}');
const view = { name: 'view', args: {} };
const count = (keys: unknown = ['k-1', 'k-2']) => ({ name: 'count_keys', args: { keys } });
const answer = { name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] }] } };
const stepsOf = (events: readonly AuditEvent[]) => events.filter((event) => event.action === STEP_ACTION).map((event) => parseAuditDetail(event.detail).step);
const closedOf = (events: readonly AuditEvent[]) => (events.find((event) => event.action === 'assistant.turn.closed')?.detail as { turn: Record<string, unknown> }).turn;

interface Script {
  readonly calls: readonly (readonly { name: string; args: Record<string, unknown> }[])[];
  readonly tools?: ReturnType<typeof standInTool>[];
  readonly over?: RigOptions;
  readonly noLedger?: boolean;
  readonly maxCalls?: number;
  readonly maxInputTokens?: number;
}

/** One turn through the route over a scripted model: its calls in order, then the answer and the end. */
async function turnOf(script: Script) {
  let model = fakeModel();
  for (const call of script.calls) model = model.respondWithTools([...call]);
  let run: AgentRun | undefined;
  const tools = script.tools ?? [standInTool()];
  const r = await rig({
    reply: VIEW,
    agent: { model: model.respondWithTools([answer]).respond(new AIMessage('Done.')), maxCalls: script.maxCalls ?? 8, ...(script.maxInputTokens === undefined ? {} : { maxInputTokens: script.maxInputTokens }), starter: starterOffer(tools), ...(script.noLedger === true ? { noLedger: true } : {}), onRun: (ran) => (run = ran) },
    ...script.over,
  });
  const outcome = await answerOf(r.route.handler(r.request(VIEW_BODY))).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  return { r, outcome, run };
}

describe('a starter tool of the host dispatch in the live turn', () => {
  it('is offered to the loop beside the product tools and runs through the dispatch with the turn\'s own bindings, one event for its step', async () => {
    const seen: Record<string, unknown>[] = [];
    const { r, outcome, run } = await turnOf({ calls: [[view], [count()]], tools: [standInTool({ seen })] });
    expect(outcome).toMatchObject({ value: { status: 'answered' } });
    expect(run?.offered[0]).toContain('count_keys');
    expect(run?.offered[0]).toContain('view');
    expect(seen).toEqual([{ keys: ['k-1', 'k-2'] }]);
    expect(stepsOf(r.events).map((step) => [step?.tool, step?.kind, step?.outcome])).toEqual([['view', 'view', 'ok'], ['count_keys', 'analysis', 'ok']]);
    expect(new Set(stepsOf(r.events).map((step) => step?.stepId)).size).toBe(2);
  });

  it('refuses a call that names a field the model must not choose (the source, the mask), with nothing run and one event for the refusal', async () => {
    const seen: Record<string, unknown>[] = [];
    const { r } = await turnOf({ calls: [[view], [{ name: 'count_keys', args: { keys: ['k'], sourceId: 'other', mask: false } }]], tools: [standInTool({ seen })] });
    expect(seen).toEqual([]);
    const steps = stepsOf(r.events);
    expect(steps.map((step) => step?.outcome)).toEqual(['ok', 'invalid-arguments']);
    expect(steps[1]).toMatchObject({ fields: expect.any(Array) });
  });

  it('is not offered, and a call to its name is refused as not offered with one event, when the turn has no ledger', async () => {
    const seen: Record<string, unknown>[] = [];
    const { run, outcome } = await turnOf({ calls: [[count()]], tools: [standInTool({ seen })], noLedger: true });
    expect(outcome).toMatchObject({ value: expect.anything() });
    expect(run?.offered[0]).not.toContain('count_keys');
    expect(seen).toEqual([]);
  });

  it('writes one event for a call to a name that is not offered', async () => {
    const { r } = await turnOf({ calls: [[{ name: 'nonesuch', args: {} }]] });
    expect(stepsOf(r.events).map((step) => step?.outcome)).toEqual(['not-offered']);
  });

  it('counts product steps and starter steps together against the turn\'s steps, in either order', async () => {
    const productFirst = await turnOf({ calls: [[view], [count()], [count()]], over: { loopSteps: 2 } });
    expect(stepsOf(productFirst.r.events).map((step) => step?.outcome)).toEqual(['ok', 'ok', 'over-ceiling']);
    expect(stepsOf(productFirst.r.events)[2]).toMatchObject({ ceiling: 'run-steps' });
    expect(productFirst.outcome).toMatchObject({ value: { status: 'answered', steps: expect.any(Number) } });
    const starterFirst = await turnOf({ calls: [[count()], [count()], [view]], over: { loopSteps: 2 } });
    expect(stepsOf(starterFirst.r.events).map((step) => step?.outcome)).toEqual(['ok', 'ok', 'over-ceiling']);
    expect(stepsOf(starterFirst.r.events)[2]).toMatchObject({ ceiling: 'calls', tool: 'view' });
  });

  it('counts the rows of a starter step against the turn\'s rows, so a later product read is refused over the ceiling', async () => {
    const { r } = await turnOf({ calls: [[count()], [view]], tools: [standInTool({ rows: 3 })], over: { loopRows: 3 } });
    expect(stepsOf(r.events).map((step) => step?.outcome)).toEqual(['ok', 'over-ceiling']);
    expect(stepsOf(r.events)[1]).toMatchObject({ ceiling: 'rows', tool: 'view' });
  });

  it('leaves a product tool its name and implementation when a starter tool has the same name: the starter tool is not offered', async () => {
    const seen: Record<string, unknown>[] = [];
    const { run, r } = await turnOf({ calls: [[view]], tools: [standInTool({ name: 'view', seen })] });
    expect((run?.offered[0] ?? []).filter((name) => name === 'view')).toHaveLength(1);
    expect(seen).toEqual([]);
    expect(stepsOf(r.events).map((step) => [step?.tool, step?.kind, step?.outcome])).toEqual([['view', 'view', 'ok']]);
  });

  it('writes exactly one event for a call refused before it reached the dispatch, of a starter tool or a product tool, each with its own kind', async () => {
    const { r } = await turnOf({ calls: [[{ name: 'count_keys', args: { keys: 'not a list' } }], [{ name: 'view', args: { extra: 1 } }]] });
    const steps = stepsOf(r.events);
    expect(steps.map((step) => [step?.tool, step?.kind, step?.outcome])).toEqual([['count_keys', 'analysis', 'invalid-arguments'], ['view', 'view', 'invalid-arguments']]);
  });

  it('refuses with AUDIT_UNAVAILABLE and shows no answer when the event of a starter step cannot be stored', async () => {
    const { r, outcome } = await turnOf({ calls: [[count()]], over: { sinkRejects: (event) => event.action === STEP_ACTION } });
    expect(outcome).toMatchObject({ error: expect.any(ExtensionRefusal) });
    expect(outcome).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(JSON.stringify(r.events)).not.toContain('is in view.');
  });

  it('ends a starter read the turn\'s deadline stops, with no answer and the step recorded as failed', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => (started = resolve));
    let rigged: Awaited<ReturnType<typeof rig>> | undefined;
    const held = standInTool({ hold: async () => {
      started();
      await gate;
      throw new Error('the read was stopped');
    } });
    const model = fakeModel().respondWithTools([count()]).respondWithTools([answer]).respond(new AIMessage('Done.'));
    rigged = await rig({ reply: VIEW, agent: { model, maxCalls: 8, starter: starterOffer([held]) } });
    const pending = answerOf(rigged.route.handler(rigged.request(VIEW_BODY)));
    await reading;
    rigged.expire();
    release();
    const outcome = await pending.then((value) => ({ value }), (error: unknown) => ({ error }));
    expect(outcome).toMatchObject({ value: { status: 'limit', limit: 'time' } });
    expect(stepsOf(rigged.events).map((step) => step?.outcome)).toEqual(['failed']);
    expect(stepsOf(rigged.events)[0]).toMatchObject({ cost: { rows: 0 } });
  });

  it('is not offered by the application as built for production until the starter tools are wired in', () => {
    const wiring = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
    expect(wiring).not.toMatch(/\bstarter:/);
  });

  it('keeps the same answer, events and model calls as before when no starter tool is offered, and when starter tools are offered but never called', async () => {
    const plain = await turnOf({ calls: [[view]], tools: [] });
    const offered = await turnOf({ calls: [[view]] });
    expect(offered.outcome).toEqual(plain.outcome);
    const bare = (events: readonly AuditEvent[]) => stepsOf(events).map((step) => ({ ...step, stepId: undefined }));
    expect(bare(offered.r.events)).toEqual(bare(plain.r.events));
    expect(offered.run?.modelCalls).toBe(plain.run?.modelCalls);
    expect(closedOf(offered.r.events)).toMatchObject({ modelCalls: closedOf(plain.r.events).modelCalls });
  });

  it('makes no model call for a starter step: a turn that reads through one makes the calls of a turn that reads through a product tool', async () => {
    const product = await turnOf({ calls: [[view], [view]], tools: [] });
    const starter = await turnOf({ calls: [[view], [count()]] });
    expect(starter.run?.modelCalls).toBe(product.run?.modelCalls);
  });

  it('leaves a starter read out when the next request is too large, as a product read is: the answer keeps the reads that fit, and the step stays in the record', async () => {
    let trimmed: Awaited<ReturnType<typeof turnOf>> | undefined;
    // the sizes depend on the texts of the turn, so the limit at which the starter read is left out is found, from the top down, not written
    for (let limit = 16_000; limit >= 3_000 && trimmed === undefined; limit -= 200) {
      const attempt = await turnOf({ calls: [[view], [count()]], tools: [standInTool({ bulk: 400 })], maxInputTokens: limit });
      const { outcome } = attempt;
      if ('value' in outcome && 'stoppedAt' in outcome.value && outcome.value.stoppedAt === 'input') trimmed = attempt;
    }
    expect(trimmed?.outcome).toMatchObject({ value: { status: 'answered', stoppedAt: 'input', reads: [{ tool: 'view' }] } });
    expect(JSON.stringify(trimmed?.outcome)).not.toContain('count_keys');
    expect(stepsOf(trimmed?.r.events ?? []).map((step) => [step?.tool, step?.outcome])).toEqual([['view', 'ok'], ['count_keys', 'ok']]);
  }, 30_000);
});
