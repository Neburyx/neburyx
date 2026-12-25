import { PACK_PATTERN_TEMPLATE_ID, SAVED_PATTERN_TEMPLATE_ID, type AskRunInput, type PatternDefinition } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { PatternRow } from '../db/patterns-repository.js';
import { AppError } from '../errors.js';
import { createStoredReferences } from '../investigations/stored-references.js';
import { parseMapping } from '../mapping/load.js';
import type { MappingModel, SourceModel } from '../mapping/model.js';
import { packPatternsOf } from '../mapping/pack-patterns.js';
import { createPatternRunService } from '../patterns/run-service.js';
import { createSavedPatternRunService } from '../patterns/saved-run-service.js';
import { baseSource, fileOf, firstSource } from '../testing/mapping.js';
import { TestExecutor } from '../testing/gate.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { TEST_KEYS } from '../testing/saved-pattern-rig.js';
import { createTemplateRunService } from '../graph/template-run-service.js';
import { sharedMappingOf } from '../testing/shared-attribute-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { communityAccess, wholeViewsOf } from '../testing/source-access.js';
import { createAskRunnerFactory, type AskRunnerServices } from './ask-runner.js';

const SOURCE = 'demo';
const CANARY = 'canary-typed-value';
const DEFINITION: PatternDefinition = { anchorType: 'maker', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker', conditions: [{ on: 'neighbor', property: 'region', op: 'eq', value: { kind: 'text', value: CANARY } }] }] };
const REF = { entityType: 'maker', stableId: 'M-1' };
const source: SourceModel = {
  ...firstSource(parseMapping(fileOf(baseSource({ id: SOURCE, entities: [{ type: 'maker', label: 'Maker', stable_id: 'makerId', filterable: ['region'], pii: [{ property: 'region', class: 'text' }] }], relationships: [{ type: 'LINKS', from: 'maker', to: 'maker', stable_id: 'linkId' }] })), 'neburyx.yaml')),
  builtInDefinitions: [{ id: 'reach-one', name: 'Reach one', definition: DEFINITION }],
};
const mapping: MappingModel = { sources: [source] };

const SAVED: PatternRow = {
  id: '0192f000-0000-7000-8000-000000000009',
  ownerId: principalFixture.id,
  sourceId: SOURCE,
  name: 'On a region',
  kind: 'definition',
  presetId: null,
  templateId: null,
  templateVersion: null,
  params: null,
  definition: DEFINITION,
  askForStartingEntity: true,
  anchorEntityType: null,
  anchorStableId: null,
  visibility: 'private',
  lastRunAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  version: 1,
};

/** The real run services over the real gate, on a source that fails any read asked of it. */
function rig() {
  const executor = new TestExecutor(() => Promise.reject(new Error('a refused run read the source')));
  const { gate } = testSourceGate(mapping, { executor });
  const access = communityAccess(mapping);
  const patternRuns = createPatternRunService({ gate, access });
  // asserted, because these runs reach none of the other services: each fails the test if it is called
  const unused = { run: () => Promise.reject(new Error('not used by a pattern run')) } as never;
  const recordPatternRun = vi.fn(() => Promise.resolve(true));
  const savedRuns = createSavedPatternRunService({ store: { readRunnablePattern: () => Promise.resolve(SAVED), recordPatternRun }, mapping, access, references: createStoredReferences(mapping, TEST_KEYS), patternRuns, templateRuns: unused, logger: { warn: () => undefined } });
  const factory = createAskRunnerFactory({ templateRuns: unused, entities: unused, degrees: unused, expansions: unused, derivedNeighbors: unused, edges: unused, searching: unused, paths: unused, fileQueries: unused, patternRuns, savedRuns, mapping, views: wholeViewsOf(mapping) });
  const runner = factory({ principal: principalFixture, traceId: 'tr-1', signal: new AbortController().signal })({ sourceId: SOURCE, mask: true });
  return { executor, recordPatternRun, runner };
}

const PACK_RUN: AskRunInput = { templateId: PACK_PATTERN_TEMPLATE_ID, params: { patternId: 'reach-one', listVersion: packPatternsOf(source).version, ref: REF } };
const RUNS: readonly (readonly [string, AskRunInput])[] = [
  ['a saved pattern', { templateId: SAVED_PATTERN_TEMPLATE_ID, params: { patternId: SAVED.id, patternVersion: 1, ref: REF } }],
  ['a pack pattern', PACK_RUN],
];

describe.each(RUNS)('Ask running %s with a condition on a masked property', (_name, asked) => {
  it.each([false, true])('refuses it as a run it cannot make, continued: %s, and reads nothing', async (continued) => {
    const { runner, executor, recordPatternRun } = rig();
    const answer = await runner.run(asked, { continue: continued });
    expect(answer).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(JSON.stringify(answer)).not.toContain(CANARY);
    expect(executor.calls).toEqual([]);
    expect(recordPatternRun).not.toHaveBeenCalled();
  });
});

describe('Ask running a pattern with a condition on a masked property, before the gate is asked', () => {
  it('refuses it and asks the gate for nothing, without relying on the gate to see it', async () => {
    const asked: string[] = [];
    // stands in for the gate and answers nothing, so only the check made before it can refuse
    const gate = new Proxy({}, { get: (_target, name) => () => (asked.push(String(name)), Promise.reject(new AppError('SOURCE_UNAVAILABLE'))) }) as unknown as Parameters<typeof createPatternRunService>[0]['gate'];
    const patternRuns = createPatternRunService({ gate, access: communityAccess(mapping) });
    const runner = createAskRunnerFactory({ patternRuns, mapping, views: wholeViewsOf(mapping) } as unknown as AskRunnerServices)({ principal: principalFixture, traceId: 'tr-1' })({ sourceId: SOURCE, mask: true });
    const answer = await runner.run(PACK_RUN).catch((error: unknown) => error);
    expect(asked).toEqual([]);
    expect(answer).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
  });
});

describe('Ask running a shared-attribute intent whose stop-list property is personal data', () => {
  const personal = sharedMappingOf({ entities: [{ type: 'maker', label: 'Maker', stable_id: 'makerId' }, { type: 'tool', label: 'Tool', stable_id: 'toolId', pii: [{ property: 'isCommon', class: 'text' }] }] });

  it('refuses it under the mask and reads nothing', async () => {
    const executor = new TestExecutor(() => Promise.reject(new AppError('SOURCE_UNAVAILABLE')));
    const { gate } = testSourceGate(personal, { executor });
    const templateRuns = createTemplateRunService({ gate, mapping: personal, access: communityAccess(personal) });
    const runner = createAskRunnerFactory({ templateRuns, mapping: personal, views: wholeViewsOf(personal) } as unknown as AskRunnerServices)({ principal: principalFixture, traceId: 'tr-1' })({ sourceId: SOURCE, mask: true });
    const answer = await runner.run({ templateId: 'shared-attribute', params: { ref: { entityType: 'maker', stableId: 'A-1' }, attributeType: 'tool', via: 'USES_TOOL' } }).catch((error: unknown) => error);
    expect(executor.calls.map((call) => call.templateId)).toEqual([]);
    expect(answer).toMatchObject({ status: 'refused' });
  });
});
