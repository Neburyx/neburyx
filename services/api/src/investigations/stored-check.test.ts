import type { ElementRef, StoredElements } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { AppError, RequestCancelled } from '../errors.js';
import type { ReadRefsCall, ReadRefsService } from '../graph/read-refs-service.js';
import type { Restriction } from '../mapping/narrow.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import type { InvestigationService } from './investigation-service.js';
import type { SourceAccess } from './source-access.js';
import { createStoredCheck } from './stored-check.js';

const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const UNDER = 'investigator.g2.s0.m0';
const element: ElementRef = { sourceId: 'demo', entityType: 'person', stableId: 'P-1' };
const COPIES: readonly StoredElements[] = [{ entities: [element], relationships: [] }];
const HIDING: Restriction = { entityTypes: ['vault'], relationshipTypes: [] };

function rig(options: { readonly action?: string; readonly state?: 'available' | 'removed' | 'repointed'; readonly of?: string; readonly restriction?: Restriction; readonly now?: string; readonly then?: string; readonly read?: (call: ReadRefsCall) => Promise<never>; readonly signal?: AbortSignal; readonly timeoutMs?: number } = {}) {
  const views: unknown[] = [];
  const reads: ReadRefsCall[] = [];
  const investigations = { stored: () => Promise.resolve({ investigation: { sourceId: options.of ?? 'demo', sourceState: options.state ?? 'available' } }) } as unknown as Pick<InvestigationService, 'stored'>;
  const access = {
    requireView: (asked: unknown) => {
      views.push(asked);
      return Promise.resolve({ policyVersion: (views.length > 1 ? options.then : undefined) ?? options.now ?? UNDER, view: { restriction: options.restriction }, masksValues: () => false });
    },
    sourceVersion: () => Promise.resolve(options.now ?? UNDER),
  } as unknown as SourceAccess;
  const readRefs: ReadRefsService = {
    read: async (call) => {
      reads.push(call);
      if (options.read !== undefined) await options.read(call);
      return { nodes: [], edges: [], missing: { entities: [], edges: [] } };
    },
  };
  const check = createStoredCheck({ investigations, access, readRefs, ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) })({ traceId: 'tr-1', principal: LOCAL_IDENTITY.principal, ...(options.action === undefined ? {} : { auditAction: options.action }), ...(options.signal === undefined ? {} : { signal: options.signal }) });
  const of = (madeUnder: string | undefined = UNDER, copies = COPIES, rejectUnfinished?: boolean) => check({ investigationId: INVESTIGATION, sourceId: 'demo', madeUnder, ...(rejectUnfinished === undefined ? {} : { rejectUnfinished }) }, copies);
  const whole = () => check({ investigationId: INVESTIGATION, sourceId: 'demo', madeUnder: UNDER, rejectUnfinished: true }, COPIES);
  const record = (copies: readonly StoredElements[], mostCopies = 2_000) => check({ investigationId: INVESTIGATION, sourceId: 'demo', madeUnder: UNDER, rejectUnfinished: true, oneRecord: { mostCopies } }, copies);
  return { of, whole, record, views, reads };
}

const person = (at: number): ElementRef => ({ ...element, stableId: `P-${at}` });
const entitiesOf = (count: number): StoredElements[] => Array.from({ length: count }, (_, at) => ({ entities: [person(at)], relationships: [] }));
const linksOf = (count: number, ends: (at: number) => readonly [ElementRef, ElementRef]): StoredElements[] =>
  Array.from({ length: count }, (_, at) => {
    const [from, to] = ends(at);
    return { entities: [], relationships: [{ sourceId: 'demo', aggregate: { type: 'paid', from, to } }] };
  });

const storedOf = (count: number): StoredElements['relationships'] => Array.from({ length: count }, (_, at) => ({ sourceId: 'demo', type: 'paid', from: 'P-1', to: 'P-2', stableId: `R-${at}` }));
const aggregatesBesideOneDerived = (count: number): StoredElements['relationships'] => [
  ...Array.from({ length: count }, (_, at) => ({ sourceId: 'demo', aggregate: { type: `paid-${at}`, from: person(1), to: person(2) } })),
  { sourceId: 'demo', derived: { ruleId: 'linked', from: person(1), to: person(2) } },
];

const outcomeOf = (asked: Promise<unknown>) => asked.then((served) => ({ served }), (refused: unknown) => refused);

describe('whether copies kept of an investigation may still be served', () => {
  it('asks nothing with no sign-in', async () => {
    const { of, views, reads } = rig({ state: 'removed', restriction: HIDING });
    expect(await of('none')).toEqual({ restricted: false, sourceChanged: false, copies: ['checked'] });
    expect([views, reads]).toEqual([[], []]);
  });

  it.each(['removed', 'repointed'] as const)('serves none of a source since %s, and reads nothing of what stands there now', async (state) => {
    const { of, views, reads } = rig({ state, restriction: HIDING });
    expect(await of()).toEqual({ restricted: false, sourceChanged: true, copies: ['unchecked'] });
    expect([views, reads]).toEqual([[], []]);
  });

  it('reads nothing of the source where the person’s access hides no type', async () => {
    const { of, views, reads } = rig();
    expect(await of()).toEqual({ restricted: false, sourceChanged: false, copies: ['checked'] });
    expect(views).toEqual([expect.not.objectContaining({ rate: 'count' })]);
    expect(reads).toEqual([]);
  });

  it('reads every element again where it hides one', async () => {
    const { of, reads } = rig({ restriction: HIDING });
    expect(await of()).toEqual({ restricted: true, sourceChanged: false, copies: ['checked'] });
    expect(reads).toHaveLength(1);
  });

  it.each(['SOURCE_UNAVAILABLE', 'QUERY_TIMEOUT'] as const)('rejects with the read’s own %s where the caller asks to be told a check did not finish, and answers the copies otherwise', async (code) => {
    const failing = () => Promise.reject(new AppError(code));
    await expect(rig({ restriction: HIDING, read: failing }).of(UNDER, COPIES, true)).rejects.toMatchObject({ code });
    expect(await rig({ restriction: HIDING, read: failing }).of()).toEqual({ restricted: true, sourceChanged: false, copies: [code === 'SOURCE_UNAVAILABLE' ? 'unreachable' : 'unchecked'] });
  });

  it('stops asking a busy source once the client has given up', async () => {
    const client = new AbortController();
    const { of, reads } = rig({
      restriction: HIDING,
      signal: client.signal,
      read: () => {
        client.abort();
        return Promise.reject(new AppError('SOURCE_BUSY'));
      },
    });
    await expect(of()).rejects.toBeInstanceOf(RequestCancelled);
    expect(reads).toHaveLength(1);
  });

  it('is CONFLICT where the decision allows other things than the copies were judged under', async () => {
    const { of, reads } = rig({ restriction: HIDING, now: 'investigator.g2.s0.m1' });
    expect(await outcomeOf(of())).toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(reads).toEqual([]);
  });

  it.each(['investigator.g2.s0.m1', 'investigator.g2.s1.m0'])('is CONFLICT where the decision changes to %s between its two decisions', async (then) => {
    const { of, reads } = rig({ restriction: HIDING, then });
    expect(await outcomeOf(of())).toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(reads).toEqual([]);
  });

  it.each(['unreadable-node', 'unreadable-edge', 'read-failed', 'read-cut'] as const)('does not check, with nothing to try again, a copy whose read is refused as %s', async (reason) => {
    const { of } = rig({ restriction: HIDING, read: () => Promise.reject(new AppError('INTERNAL_ERROR', undefined, reason)) });
    expect(await of()).toMatchObject({ copies: ['unchecked'] });
  });

  it('leaves any other internal error an error', async () => {
    const { of } = rig({ restriction: HIDING, read: () => Promise.reject(new AppError('INTERNAL_ERROR')) });
    await expect(of()).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it.each([
    ['the source cannot be reached', new AppError('SOURCE_UNAVAILABLE'), 'SOURCE_UNAVAILABLE'],
    ['a read runs out of time', new AppError('QUERY_TIMEOUT'), 'QUERY_TIMEOUT'],
    ['a record cannot be read', new AppError('INTERNAL_ERROR', undefined, 'unreadable-node'), 'INTERNAL_ERROR'],
  ])('rejects with why, for a caller that asks for a whole check, where %s', async (_label, failure, code) => {
    const { whole } = rig({ restriction: HIDING, read: () => Promise.reject(failure) });
    await expect(whole()).rejects.toMatchObject({ code });
  });

  it('rejects, for a caller that asks for a whole check, where its own time runs out', async () => {
    const { whole } = rig({ restriction: HIDING, timeoutMs: 5, read: (call) => new Promise<never>((_resolve, reject) => call.signal?.addEventListener('abort', () => reject(new RequestCancelled()))) });
    await expect(whole()).rejects.toMatchObject({ code: 'QUERY_TIMEOUT' });
  });

  it('is not checked for another source than the investigation’s', async () => {
    const { of } = rig({ of: 'other' });
    await expect(of()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('asks for the source under the action of the route that asks, so that a refusal is recorded under it', async () => {
    const { of, views } = rig({ restriction: HIDING, action: 'screening.read' });
    await of();
    expect(views).toEqual([expect.objectContaining({ auditAction: 'screening.read' }), expect.objectContaining({ auditAction: 'screening.read' })]);
  });

  it('leaves a read that cannot be audited as AUDIT_UNAVAILABLE', async () => {
    const { of } = rig({ restriction: HIDING, read: () => Promise.reject(new AppError('AUDIT_UNAVAILABLE')) });
    await expect(of()).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });

  it.each([
    ['entities', entitiesOf(301), 4],
    ['aggregated edges, with both their ends', linksOf(101, (at) => [person(at), person(at + 1)]), 2],
  ])('reads one record that holds more %s than one copy may', async (_label, copies, chunks) => {
    const { record, reads } = rig({ restriction: HIDING });
    expect((await record(copies)).copies).toEqual(copies.map(() => 'checked'));
    expect(reads).toHaveLength(chunks);
  });

  it('reads each element of a record once however many copies name it', async () => {
    const { record, reads } = rig({ restriction: HIDING });
    const copies = [...entitiesOf(300), ...entitiesOf(300)];
    expect((await record(copies)).copies).toEqual(copies.map(() => 'checked'));
    expect(reads).toHaveLength(3);
  });

  it('counts the copies of a record against the most it may hold, not the ends of its edges', async () => {
    const { record, reads } = rig({ restriction: HIDING });
    const copies = linksOf(10, (at) => [person(2 * at), person(2 * at + 1)]);
    expect((await record(copies, 10)).copies).toEqual(copies.map(() => 'checked'));
    expect(reads).toHaveLength(1);
  });

  it('rejects a record of more copies than it may hold, with nothing read', async () => {
    const { record, reads } = rig({ restriction: HIDING });
    await expect(record(entitiesOf(11), 10)).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'record-no-longer-valid' } });
    expect(reads).toEqual([]);
  });

  it('limits each copy on its own where they are not one record', async () => {
    const { of, reads } = rig({ restriction: HIDING });
    expect((await of(UNDER, entitiesOf(301))).copies).toEqual(Array.from({ length: 301 }, () => 'checked'));
    expect(reads).toHaveLength(4);
  });

  it.each([
    ['300 stored relationships', storedOf(300), 'checked'],
    ['301 stored relationships', storedOf(301), 'unchecked'],
    ['99 aggregated edges and a derived one', aggregatesBesideOneDerived(99), 'checked'],
    ['100 aggregated edges and a derived one', aggregatesBesideOneDerived(100), 'unchecked'],
  ])('holds one copy of %s to its limit', async (_label, relationships, answer) => {
    const { of, reads } = rig({ restriction: HIDING });
    expect((await of(UNDER, [{ entities: [], relationships }])).copies).toEqual([answer]);
    expect(reads.length > 0).toBe(answer === 'checked');
  });
});
