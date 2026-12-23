import { PACK_PATTERN_TEMPLATE_ID, type AskRun, type PatternDefinition } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import type { MappingModel, SourceModel } from '../mapping/model.js';
import { packPatternsOf } from '../mapping/pack-patterns.js';
import { baseSource, fileOf, firstSource } from '../testing/mapping.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { createAskRunnerFactory, type AskRunnerServices } from './ask-runner.js';
import { wholeViewsOf } from '../testing/source-access.js';

const SOURCE = 'demo';
const REF = { entityType: 'node_a', stableId: 'a-1' };
const DEFINITION: PatternDefinition = { anchorType: 'node_a', steps: [{ direction: 'out', relationshipTypes: ['LINKS'], arrivesAt: 'node_b' }] };
const source: SourceModel = {
  ...firstSource(parseMapping(fileOf(baseSource({ id: SOURCE })), 'neburyx.yaml')),
  presets: [{ id: 'shared-one', name: 'Shared one', template: 'shared-attribute', bind: { anchor: 'node_a', attribute: 'node_b', via: 'LINKS' }, labels: {} }],
  builtInDefinitions: [{ id: 'reach-one', name: 'Reach one', definition: DEFINITION }],
};
const mapping: MappingModel = { sources: [source] };
const VERSION = packPatternsOf(source).version;
const signal = new AbortController().signal;

/** Services that record the pattern runs asked of them; every other service fails the test if called. */
function rig() {
  const calls: { service: string; request: Record<string, unknown> }[] = [];
  const answering = (service: string, answer: unknown) => vi.fn(async (request: Record<string, unknown>) => (calls.push({ service, request }), answer));
  const never = { run: vi.fn(() => Promise.reject(new Error('not called'))) };
  // asserted, because these stubs answer only what the runner calls here; the whole set of services needs a built application
  const services = {
    templateRuns: { run: answering('templateRuns', { status: 'ok', templateId: 'shared-attribute', templateVersion: '1', count: { quality: 'exact', value: 0, scope: 'template:shared-attribute' }, matchIds: [], nodes: [], edges: [], notices: [], warnings: [] }) },
    patternRuns: { run: answering('patternRuns', { status: 'ok', templateVersion: '4', count: { quality: 'exact', value: 0, scope: 'template:pattern' }, matches: [], nodes: [], edges: [], notices: [], warnings: [] }) },
    savedRuns: { find: never.run, run: never.run },
    mapping,
    views: wholeViewsOf(mapping),
  } as unknown as AskRunnerServices;
  const runner = createAskRunnerFactory(services)({ principal: principalFixture, traceId: 'tr-1', signal })({ sourceId: SOURCE, mask: true });
  return { calls, runner };
}

const refusalOf = async (answer: Promise<AskRun>) => {
  const settled = await answer;
  if (settled.status !== 'refused') throw new Error('not refused');
  return settled.refusal;
};

describe('the run of a pack pattern (failure cases first)', () => {
  it('is refused when the list the run is bound to is not the mapping\'s, when no pattern of the list has the id, and when the start is not of the pattern\'s type, and nothing is run', async () => {
    const { calls, runner } = rig();
    const asked = (params: Record<string, unknown>) => runner.run({ templateId: PACK_PATTERN_TEMPLATE_ID, params: { patternId: 'reach-one', listVersion: VERSION, ref: REF, ...params } });
    expect(await refusalOf(asked({ listVersion: 'patterns:another' }))).toMatchObject({ code: 'CONFLICT' });
    expect(await refusalOf(asked({ patternId: 'no-such-pattern' }))).toMatchObject({ code: 'NOT_FOUND' });
    expect(await refusalOf(asked({ ref: { entityType: 'node_b', stableId: 'b-1' } }))).toMatchObject({ code: 'ASK_INTENT_INVALID' });
    expect(calls).toEqual([]);
  });

  it('takes no definition, template or text from the caller: any member beside the id, the version, the start and the page is refused', async () => {
    const { calls, runner } = rig();
    for (const extra of [{ definition: DEFINITION }, { template: 'shared-attribute' }, { query: 'MATCH (n) RETURN n' }]) {
      expect((await runner.run({ templateId: PACK_PATTERN_TEMPLATE_ID, params: { patternId: 'reach-one', listVersion: VERSION, ref: REF, ...extra } })).status).toBe('refused');
    }
    expect(calls).toEqual([]);
  });

  it('runs a definition of the pack as a pattern run of the mapping\'s own definition, from the start, with the page, the mask and the signal', async () => {
    const { calls, runner } = rig();
    const answer = await runner.run({ templateId: PACK_PATTERN_TEMPLATE_ID, params: { patternId: 'reach-one', listVersion: VERSION, ref: REF, limit: 25 } });
    expect(answer).toMatchObject({ status: 'ok', result: { templateId: PACK_PATTERN_TEMPLATE_ID, result: { status: 'ok', matches: [] } } });
    expect(calls).toEqual([{ service: 'patternRuns', request: { traceId: 'tr-1', principal: principalFixture, sourceId: SOURCE, mask: true, definition: DEFINITION, anchor: REF, limit: 25, continue: false, signal } }]);
  });

  it('runs a preset of the pack as the template run of the preset, from the start, with the page', async () => {
    const { calls, runner } = rig();
    const answer = await runner.run({ templateId: PACK_PATTERN_TEMPLATE_ID, params: { patternId: 'shared-one', listVersion: VERSION, ref: REF, limit: 25 } });
    expect(answer).toMatchObject({ status: 'ok', result: { templateId: PACK_PATTERN_TEMPLATE_ID, result: { status: 'ok', matchIds: [] } } });
    expect(calls).toEqual([{ service: 'templateRuns', request: expect.objectContaining({ sourceId: SOURCE, mask: true, id: 'shared-one', params: { ref: REF, limit: 25 }, continue: false }) }]);
  });

  it('runs a definition only where the services can run one', async () => {
    // asserted, because only the parts that decide what can run are needed; the whole set of services needs a built application
    const services = { templateRuns: { run: vi.fn() }, savedRuns: { find: vi.fn(), run: vi.fn() }, mapping, views: wholeViewsOf(mapping) } as unknown as AskRunnerServices;
    const without = createAskRunnerFactory(services)({ principal: principalFixture, traceId: 'tr-1', signal })({ sourceId: SOURCE, mask: true });
    expect(await refusalOf(without.run({ templateId: PACK_PATTERN_TEMPLATE_ID, params: { patternId: 'reach-one', listVersion: VERSION, ref: REF } }))).toMatchObject({ code: 'NOT_FOUND' });
  });
});
