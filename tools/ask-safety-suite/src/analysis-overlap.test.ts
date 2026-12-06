import { ANALYSIS_LIMIT_DEFAULTS, type AnalysisSettings } from '@neburyx/ee-assistant-agent';
import { analysisRunnerForTest } from '@neburyx/ee-assistant-agent/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startAssistantApp, type AssistantApp } from '../../../services/api/src/testing/assistant-turns.js';
import { SHAPES, analysisRig, heavyGraph, rolesOf } from '../../../ee/ask/src/testing/analysis-rig.js';
import { workerLedger } from '../../../ee/ask/src/testing/worker-ledger.js';
import { startModelStub, type ModelStub } from './stub.js';

vi.setConfig({ testTimeout: 60000 });

const SETTINGS: AnalysisSettings = { limits: { ...ANALYSIS_LIMIT_DEFAULTS, maxElements: 10000, maxEdges: 50000, maxSteps: 50000000, deadlineMs: 30000 }, maxWorkers: 1 };
const HEAVY_SIZE = [1000, 20000] as const;
const ROUTE = '/v1/me';

let stub: ModelStub;
let app: AssistantApp;
let origin = '';
beforeAll(async () => {
  stub = await startModelStub();
  app = await startAssistantApp({ model: stub, respond: () => undefined });
  origin = await app.baseUrl();
});
afterAll(async () => {
  await app.close();
  await stub.close();
});

const timed = async (): Promise<{ readonly status: number; readonly ms: number }> => {
  const started = performance.now();
  const response = await fetch(`${origin}${ROUTE}`);
  await response.arrayBuffer();
  return { status: response.status, ms: performance.now() - started };
};

describe.each(SHAPES)('a route of the real application while a worker run is executing, $name', (shape) => {
  const projectionOf = async () => {
    const input = await analysisRig({ ...heavyGraph(shape.party, shape.plainRel, ...HEAVY_SIZE), roles: rolesOf(shape), settings: SETTINGS }).input();
    if (input.status !== 'ok') throw new Error('the input was not read');
    return input.projection;
  };

  it('canary: a request made after the run has finished is recorded after the analysis, so the order check can fail', async () => {
    const projection = await projectionOf();
    const events: string[] = [];
    await analysisRunnerForTest(SETTINGS).run({ algorithm: 'louvain_communities', version: '1.0.0', projection }).then(() => events.push('analysis'));
    await timed();
    events.push('request');
    expect(events).toEqual(['analysis', 'request']);
  });

  it('answers the route while the communities run is still executing in its worker, and the run finishes after the answer', async () => {
    const projection = await projectionOf();
    const idle = await timed();
    expect(idle.status).toBe(200);
    const ledger = workerLedger();
    try {
      const events: string[] = [];
      const run = analysisRunnerForTest(SETTINGS)
        .run({ algorithm: 'louvain_communities', version: '1.0.0', projection })
        .then((done) => (events.push('analysis'), done));
      await ledger.whenLive(1);
      expect(ledger.live()).toBe(1);
      const during = await timed();
      events.push('request');
      expect(during.status).toBe(200);
      expect(events).toEqual(['request']);
      expect(ledger.live()).toBe(1);
      const done = await run;
      expect(events).toEqual(['request', 'analysis']);
      expect(done.completion.status).toBe('complete');
      process.stdout.write(`overlap timing ${shape.name}: request alone ${idle.ms.toFixed(1)} ms, request while the worker ran ${during.ms.toFixed(1)} ms\n`);
    } finally {
      ledger.stop();
    }
  });
});
