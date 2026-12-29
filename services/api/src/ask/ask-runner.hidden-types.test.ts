import { PACK_PATTERN_TEMPLATE_ID, type AuditEvent } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors.js';
import { createSourceAccess } from '../investigations/source-access.js';
import type { SourceModel } from '../mapping/model.js';
import { narrowSource } from '../mapping/narrow.js';
import { packPatternsOf } from '../mapping/pack-patterns.js';
import { communitySeams } from '../seams/community-seams.js';
import { changingPolicy, DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { createDerivedNeighborsService } from '../graph/derived-neighbors-service.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { createAskRunnerFactory, type AskRunnerServices } from './ask-runner.js';

const mapping = hiddenMapping();
const VERSION = packPatternsOf(mapping.sources[0]).version;
/** The version of the list a person with this much hidden is offered. */
const offeredTo = (hidden: Hidden): string => packPatternsOf(narrowSource(mapping.sources[0] as SourceModel, { entityTypes: hidden.entityTypes ?? [], relationshipTypes: hidden.relationshipTypes ?? [] }).source).version;
const REF = { entityType: 'person', stableId: 'p1' };

function rig(hidden: Hidden) {
  const derive = vi.fn(() => Promise.resolve({ ref: { sourceId: 'demo', ...REF }, results: [] }));
  const run = vi.fn(() => Promise.resolve({ status: 'ok' }));
  const views = createSourceAccess({ durableAudit: communitySeams().audit, mapping, seams: { policy: restrictingPolicy({ [principalFixture.id]: hidden }), audit: communitySeams().audit }, declaredTypesOf: DECLARED, logger: { warn: () => undefined } });
  const search = vi.fn(() => Promise.resolve({ sourceId: 'demo' }));
  const more = vi.fn(() => Promise.resolve({ sourceId: 'demo' }));
  // asserted, because a run of these intents calls only these services and the whole set needs a built application
  const read = vi.fn(() => Promise.reject(new AppError('NOT_FOUND')));
  const services = { edges: { read }, derivedNeighbors: { derive }, templateRuns: { run }, patternRuns: { run }, searching: { search, more }, mapping, views } as unknown as AskRunnerServices;
  const runner = createAskRunnerFactory(services)({ principal: principalFixture, traceId: 't' })({ sourceId: 'demo', mask: false });
  const rule = (ruleId: string) => runner.run({ templateId: 'derived-rule-run', params: { ref: REF, ruleId } });
  const pattern = (patternId: string, listVersion = offeredTo(hidden)) => runner.run({ templateId: PACK_PATTERN_TEMPLATE_ID, params: { patternId, listVersion, ref: REF } });
  const narrowed = { group: 'exact' as const };
  const searched = () => runner.searchNarrowed?.({ params: { text: 'x', entityTypes: ['person', 'vault'] }, narrow: narrowed });
  const resumed = () => runner.resume?.({ templateId: 'search', params: { text: 'x', entityTypes: ['person', 'vault'] }, resume: { group: 'exact', cursor: 'c' }, narrow: narrowed });
  const support = () => runner.run({ templateId: 'derived-edge-support', params: { ruleId: 'through-item', ends: [REF, { entityType: 'person', stableId: 'p2' }] } });
  return { rule, pattern, derive, run, searched, resumed, support, read };
}

describe('an Ask run of a derived rule whose access changes between the checks made before it reads', () => {
  const changed = (after: Parameters<typeof changingPolicy>[0]) => {
    const { policy, arm } = changingPolicy(after);
    const events: AuditEvent[] = [];
    const audit = { record: (event: AuditEvent) => Promise.resolve(void events.push(event)) };
    const views = createSourceAccess({ durableAudit: audit, mapping, seams: { policy, audit }, declaredTypesOf: DECLARED, logger: { warn: () => undefined } });
    const runMany = vi.fn(() => Promise.reject(new Error('the source was read')));
    const derivedNeighbors = createDerivedNeighborsService({ gate: { runMany } as never, access: views, entities: { read: runMany } as never });
    const runner = createAskRunnerFactory({ derivedNeighbors, mapping, views } as unknown as AskRunnerServices)({ principal: principalFixture, traceId: 't' })({ sourceId: 'demo', mask: false });
    arm();
    return { events, runMany, asked: () => runner.run({ templateId: 'derived-rule-run', params: { ref: REF, ruleId: 'through-item' } }) };
  };

  it('answers that the access changed when the rule leaves the view between them, never an exact zero, and reads nothing', async () => {
    const { asked, runMany } = changed({ entityTypes: ['item'] });
    expect(await asked()).toMatchObject({ status: 'refused', refusal: { code: 'CONFLICT', reason: 'read-access-changed' } });
    expect(runMany).not.toHaveBeenCalled();
  });

  it('answers not found when access to the source ends between them, and records one refusal', async () => {
    const { asked, events, runMany } = changed('ended');
    expect(await asked()).toMatchObject({ status: 'refused', refusal: { code: 'NOT_FOUND' } });
    expect(events).toEqual([expect.objectContaining({ actorId: principalFixture.id, result: 'denied', sourceId: 'demo', traceId: 't' })]);
    expect(runMany).not.toHaveBeenCalled();
  });
});

describe('an Ask run for a person a type is hidden from', () => {
  it('answers a rule through a hidden type as one the mapping does not declare, and never with a zero under its name', async () => {
    const { rule, derive } = rig({ entityTypes: ['vault'] });
    const hidden = await rule('through-vault');
    expect(hidden.status).toBe('refused');
    expect(hidden).toEqual(await rule('unheard-of'));
    expect(hidden).toMatchObject({ status: 'refused' });
    expect(JSON.stringify(hidden)).not.toContain('through-vault');
    expect(derive).not.toHaveBeenCalled();
  });

  it('reads the evidence of a derived pair through the read the route answers from, so a pair with no support that can be seen is as one with no chain', async () => {
    const { support, read } = rig({ entityTypes: ['vault'] });
    expect(await support()).toMatchObject({ status: 'refused', refusal: { code: 'NOT_FOUND' } });
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ ref: { sourceId: 'demo', derived: expect.objectContaining({ ruleId: 'through-item' }) as unknown } }));
  });

  it('gives the count of a rule as the route gave it, with no number when it has none', async () => {
    const { rule, derive } = rig({ entityTypes: ['vault'] });
    const result = { ruleId: 'through-item', ruleVersion: 1, count: { quality: 'unknown', scope: 'derived:neighbors' }, nodes: [], edges: [], warnings: [] };
    derive.mockResolvedValueOnce({ ref: { sourceId: 'demo', ...REF }, results: [result] } as never);
    const answer = await rule('through-item');
    expect(JSON.stringify(answer).match(/"quality":"\w+"/g)).toEqual(['"quality":"unknown"']);
    expect(answer).toMatchObject({ status: 'ok', result: { result: { results: [result] } } });
  });

  it('keeps the name and the exact zero of a rule the person holds', async () => {
    const { rule } = rig({ entityTypes: ['vault'] });
    expect(await rule('through-item')).toMatchObject({ status: 'ok', result: { result: { results: [{ ruleId: 'through-item', count: { quality: 'exact', value: 0 } }] } } });
  });

  it('answers a pack pattern that names a hidden type as one the list does not hold, and runs one that does not', async () => {
    const { pattern, run } = rig({ entityTypes: ['vault'] });
    const hidden = await pattern('own-vault');
    expect(hidden.status === 'refused' && hidden.refusal.code).toBe('NOT_FOUND');
    expect(hidden).toEqual(await pattern('unheard-of'));
    expect(hidden).toMatchObject({ status: 'refused', refusal: { code: 'NOT_FOUND' } });
    expect(run).not.toHaveBeenCalled();
    expect(await pattern('own-item')).toMatchObject({ status: 'ok' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('takes a list that is not the one the person is offered as changed, and runs nothing', async () => {
    const { pattern, run } = rig({ entityTypes: ['vault'] });
    expect(offeredTo({ entityTypes: ['vault'] })).not.toBe(VERSION);
    for (const stale of [VERSION, 'patterns:old']) expect(await pattern('own-item', stale)).toMatchObject({ status: 'refused', refusal: { code: 'CONFLICT' } });
    expect(run).not.toHaveBeenCalled();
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
