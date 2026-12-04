import type { AuditEvent, Count, DegreePreview } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { AppError, RequestCancelled } from '../errors.js';
import type { Principal } from '../seams/seams.js';
import type { DegreePreviewService } from './degree-preview-service.js';
import { createRankedReadGuard, rankedReadOffer, type RankedReadPair } from './ranked-read-guard.js';

const MAX = 100_000;
const CAP = 500;
const exact = (value: number): Count => ({ value, quality: 'exact', scope: 's' });
const sent: RankedReadPair = { relationshipType: 'SENT', direction: 'out' };
const got: RankedReadPair = { relationshipType: 'GOT', direction: 'in' };

const previewOf = (...counts: readonly [RankedReadPair, Count][]): DegreePreview => ({
  ref: { sourceId: 'demo', entityType: 'hub', stableId: 'H-1' },
  total: { quality: 'unknown', scope: 's' },
  byType: counts.map(([pair, count]) => ({ relationshipType: pair.relationshipType, direction: pair.direction, count, neighborTypes: ['leaf'] })),
  byNeighborType: [],
  warnings: [],
  pageSize: 25,
  heavyOpThreshold: CAP,
});

describe('the decision to refuse a ranking from the degree counts', () => {
  it('does not refuse at the bound and refuses one relationship above it', () => {
    expect(rankedReadOffer(previewOf([sent, exact(MAX)]), [sent], MAX, CAP)).toBeUndefined();
    expect(rankedReadOffer(previewOf([sent, exact(MAX + 1)]), [sent], MAX, CAP)).toBeDefined();
  });

  it('sums the types and directions the request reads, and counts a pair the preview does not hold as nothing', () => {
    const preview = previewOf([sent, exact(60_000)], [got, exact(60_000)]);
    expect(rankedReadOffer(preview, [sent], MAX, CAP)).toBeUndefined();
    expect(rankedReadOffer(preview, [sent, got], MAX, CAP)).toBeDefined();
    expect(rankedReadOffer(preview, [sent, { relationshipType: 'OTHER', direction: 'out' }], MAX, CAP)).toBeUndefined();
  });

  it('offers the narrowed ranking when one type is exact and within the bound, and the unranked page otherwise', () => {
    expect(rankedReadOffer(previewOf([sent, exact(MAX + 5)], [got, exact(10)]), [sent, got], MAX, CAP)).toBe('narrow-relationship-types');
    expect(rankedReadOffer(previewOf([sent, exact(MAX + 5)], [got, exact(MAX + 5)]), [sent, got], MAX, CAP)).toBe('unranked-expand');
    expect(rankedReadOffer(previewOf([sent, exact(MAX + 5)], [got, { value: 10, quality: 'lowerBound', scope: 's' }]), [sent, got], MAX, CAP)).toBe('unranked-expand');
  });

  it('reads a lower bound as its floor, an estimate as the cap, and an unknown count as nothing, so none refuses by guess', () => {
    expect(rankedReadOffer(previewOf([sent, { value: MAX + 1, quality: 'lowerBound', scope: 's' }]), [sent], MAX, CAP)).toBeDefined();
    expect(rankedReadOffer(previewOf([sent, { value: CAP, quality: 'lowerBound', scope: 's' }]), [sent], MAX, CAP)).toBeUndefined();
    expect(rankedReadOffer(previewOf([sent, { value: 9_000_000, quality: 'estimated', scope: 's' }]), [sent], MAX, CAP)).toBeUndefined();
    expect(rankedReadOffer(previewOf([sent, { quality: 'unknown', scope: 's' }]), [sent], MAX, CAP)).toBeUndefined();
  });

  it('refuses an estimate only when the cap itself is above the bound', () => {
    expect(rankedReadOffer(previewOf([sent, { value: 9_000_000, quality: 'estimated', scope: 's' }]), [sent], MAX, MAX + 1)).toBeDefined();
  });
});

const principal: Principal = { id: 'u-1', displayName: 'U', role: 'investigator' };
const request = { traceId: 'tr-1', principal, sourceId: 'demo', entityType: 'hub', stableId: 'H-1', mask: false, pairs: [sent], maxNeighbors: MAX, cap: CAP };

function guardOf(degrees: DegreePreviewService['preview'], store: (event: AuditEvent) => Promise<void> = () => Promise.resolve()) {
  const events: AuditEvent[] = [];
  const guard = createRankedReadGuard({ degrees: { preview: degrees }, audit: { record: (event) => (events.push(event), store(event)) }, logger: { warn: () => undefined } });
  return { guard, events };
}

describe('the guard of a ranking', () => {
  it('lets a ranking run when the count is within the bound and writes no event of its own', async () => {
    const { guard, events } = guardOf(async () => previewOf([sent, exact(10)]));
    await expect(guard.check(request)).resolves.toBeUndefined();
    expect(events).toEqual([]);
  });

  it('refuses with the code, the reason and the offer, and records one refused event with no value and no detail', async () => {
    const { guard, events } = guardOf(async () => previewOf([sent, exact(MAX + 1)]));
    await expect(guard.check(request)).rejects.toMatchObject({ code: 'QUERY_BUDGET_EXCEEDED', details: { reason: 'ranked-read-too-costly', offer: 'unranked-expand' } });
    expect(events).toEqual([{ actorId: 'u-1', actorRole: 'investigator', action: 'graph.expand', result: 'refused', sourceId: 'demo', resourceType: 'ranked-read-too-costly', traceId: 'tr-1' }]);
  });

  it('ends with AUDIT_UNAVAILABLE and not with the refusal when the event cannot be stored', async () => {
    const { guard } = guardOf(async () => previewOf([sent, exact(MAX + 1)]), () => Promise.reject(new Error('the store is down')));
    await expect(guard.check(request)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });

  it.each(['NOT_FOUND', 'QUERY_TIMEOUT', 'SOURCE_UNAVAILABLE', 'SOURCE_BUSY', 'INTERNAL_ERROR'] as const)('leaves the ranking to its own budget when the degree read ends in %s', async (code) => {
    const { guard, events } = guardOf(async () => Promise.reject(new AppError(code)));
    await expect(guard.check(request)).resolves.toBeUndefined();
    expect(events).toEqual([]);
  });

  it('does not take a cancel, a rate limit or an unstorable degree event for a failed count', async () => {
    await expect(guardOf(async () => Promise.reject(new RequestCancelled())).guard.check(request)).rejects.toBeInstanceOf(RequestCancelled);
    await expect(guardOf(async () => Promise.reject(new AppError('AUDIT_UNAVAILABLE'))).guard.check(request)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    await expect(guardOf(async () => Promise.reject(new AppError('RATE_LIMITED'))).guard.check(request)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });
});
