import { CONFORMANCE_CASES, CONFORMANCE_SCENARIOS, createScenarioRig, type ConformanceRig, type ConformanceScenario } from '@neburyx-kit/llm-runtime/testing';
import { describe, expect, it } from 'vitest';

interface Outcome {
  readonly name: string;
  readonly arranged: ConformanceScenario[];
  readonly error: string | undefined;
}

/** Runs every case once, each on a rig of its own that records the scenarios the case arranges, and returns what each did. */
async function runCases(make: () => ConformanceRig): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  for (const conformanceCase of CONFORMANCE_CASES) {
    const rig = make();
    const arranged: ConformanceScenario[] = [];
    try {
      await conformanceCase.run({ model: rig.model, arrange: (scenario) => (arranged.push(scenario), rig.arrange(scenario)) });
      outcomes.push({ name: conformanceCase.name, arranged, error: undefined });
    } catch (error) {
      outcomes.push({ name: conformanceCase.name, arranged, error: error instanceof Error ? error.name : 'thrown' });
    }
  }
  return outcomes;
}

describe('the conformance cases of the pinned llm-runtime, on its reference rig', () => {
  it('lists scenarios and cases, runs each case once, passes each, and arranges every scenario of the list', async () => {
    expect(CONFORMANCE_SCENARIOS.length).toBeGreaterThan(0);
    expect(CONFORMANCE_CASES.length).toBeGreaterThan(0);
    const outcomes = await runCases(() => createScenarioRig());
    expect(outcomes.map((outcome) => outcome.name)).toEqual(CONFORMANCE_CASES.map((conformanceCase) => conformanceCase.name));
    expect(outcomes.filter((outcome) => outcome.error !== undefined).map((outcome) => outcome.name)).toEqual([]);
    const arranged = new Set(outcomes.flatMap((outcome) => outcome.arranged));
    expect(CONFORMANCE_SCENARIOS.filter((scenario) => !arranged.has(scenario))).toEqual([]);
  });

  it('fails, naming the case that arranged the scenario, when the reply of one scenario is replaced with a wrong one', async () => {
    const outcomes = await runCases(() => createScenarioRig({ overrides: { timeout: { kind: 'ok', text: 'an answer, where the scenario asked for a timeout' } } }));
    const failed = outcomes.filter((outcome) => outcome.error !== undefined);
    expect(failed.length).toBeGreaterThan(0);
    for (const outcome of failed) expect(outcome.arranged).toContain('timeout');
  });

  it('fails when the rig arranges nothing', async () => {
    const real = createScenarioRig();
    const outcomes = await runCases(() => ({ model: real.model, arrange: () => undefined }));
    expect(outcomes.filter((outcome) => outcome.error !== undefined).length).toBeGreaterThan(0);
  });
});
