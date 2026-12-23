import { PACK_PATTERN_TEMPLATE_ID } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createSourceAccess } from '../investigations/source-access.js';
import { packPatternsOf } from '../mapping/pack-patterns.js';
import { communitySeams } from '../seams/community-seams.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { createAskRunnerFactory, type AskRunnerServices } from './ask-runner.js';

const mapping = hiddenMapping();
const VERSION = packPatternsOf(mapping.sources[0]).version;
const REF = { entityType: 'person', stableId: 'p1' };

function rig(hidden: Hidden) {
  const derive = vi.fn(() => Promise.resolve({ ref: { sourceId: 'demo', ...REF }, results: [] }));
  const run = vi.fn(() => Promise.resolve({ status: 'ok' }));
  const views = createSourceAccess({ mapping, seams: { policy: restrictingPolicy({ [principalFixture.id]: hidden }), audit: communitySeams().audit }, declaredTypesOf: DECLARED, logger: { warn: () => undefined } });
  const search = vi.fn(() => Promise.resolve({ sourceId: 'demo' }));
  const more = vi.fn(() => Promise.resolve({ sourceId: 'demo' }));
  // asserted, because a run of these intents calls only these services and the whole set needs a built application
  const services = { derivedNeighbors: { derive }, templateRuns: { run }, patternRuns: { run }, searching: { search, more }, mapping, views } as unknown as AskRunnerServices;
  const runner = createAskRunnerFactory(services)({ principal: principalFixture, traceId: 't' })({ sourceId: 'demo', mask: false });
  const rule = (ruleId: string) => runner.run({ templateId: 'derived-rule-run', params: { ref: REF, ruleId } });
  const pattern = (patternId: string) => runner.run({ templateId: PACK_PATTERN_TEMPLATE_ID, params: { patternId, listVersion: VERSION, ref: REF } });
  const narrowed = { group: 'exact' as const };
  const searched = () => runner.searchNarrowed?.({ params: { text: 'x', entityTypes: ['person', 'vault'] }, narrow: narrowed });
  const resumed = () => runner.resume?.({ templateId: 'search', params: { text: 'x', entityTypes: ['person', 'vault'] }, resume: { group: 'exact', cursor: 'c' }, narrow: narrowed });
  return { rule, pattern, derive, run, searched, resumed };
}

describe('an Ask run for a person a type is hidden from', () => {
  it('answers a rule through a hidden type as one the mapping does not declare, and never with a zero under its name', async () => {
    const { rule, derive } = rig({ entityTypes: ['vault'] });
    const hidden = await rule('through-vault');
    expect(hidden).toEqual(await rule('unheard-of'));
    expect(hidden).toMatchObject({ status: 'refused' });
    expect(JSON.stringify(hidden)).not.toContain('through-vault');
    expect(derive).not.toHaveBeenCalled();
  });

  it('keeps the name and the exact zero of a rule the person holds', async () => {
    const { rule } = rig({ entityTypes: ['vault'] });
    expect(await rule('through-item')).toMatchObject({ status: 'ok', result: { result: { results: [{ ruleId: 'through-item', count: { quality: 'exact', value: 0 } }] } } });
  });

  it('answers a pack pattern that names a hidden type as one the list does not hold, and runs one that does not', async () => {
    const { pattern, run } = rig({ entityTypes: ['vault'] });
    const hidden = await pattern('own-vault');
    expect(hidden).toEqual(await pattern('unheard-of'));
    expect(hidden).toMatchObject({ status: 'refused', refusal: { code: 'NOT_FOUND' } });
    expect(run).not.toHaveBeenCalled();
    expect(await pattern('own-item')).toMatchObject({ status: 'ok' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('states of a narrowed search and of its next page only the types of the person\'s view', async () => {
    const { searched, resumed } = rig({ entityTypes: ['vault'] });
    expect(await searched()).toMatchObject({ status: 'ok', result: { narrowed: { entityTypes: ['person'] } } });
    expect(await resumed()).toMatchObject({ status: 'ok', result: { narrowed: { entityTypes: ['person'] } } });
    const whole = rig({});
    expect(await whole.searched()).toMatchObject({ status: 'ok', result: { narrowed: { entityTypes: ['person', 'vault'] } } });
  });

  it('runs the same rule and pattern for a person nothing is hidden from', async () => {
    const { rule, pattern } = rig({});
    expect(await rule('through-vault')).toMatchObject({ status: 'ok' });
    expect(await pattern('own-vault')).toMatchObject({ status: 'ok' });
  });
});
