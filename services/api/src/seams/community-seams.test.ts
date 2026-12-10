import { describe, expect, it, vi } from 'vitest';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { communityAskClassifier, communityAudit, communityEvidencePacks, communityPolicy, communitySeams } from './community-seams.js';
import type { AuditEvent } from './seams.js';

describe('the Community policy provider', () => {
  it.each(['source-a', 'source-b', ''])('allows the local principal for source %j', async (sourceId) => {
    const decision = await communityPolicy.authorizeSource({ principal: LOCAL_IDENTITY.principal, sourceId });
    expect(decision).toEqual({ allowed: true });
  });
});

describe('the Community audit sink', () => {
  const event: AuditEvent = Object.freeze({
    actorId: LOCAL_IDENTITY.principal.id,
    actorRole: LOCAL_IDENTITY.principal.role,
    action: 'graph.expand',
    result: 'success',
    sourceId: 'source-a',
    traceId: 'tr-1',
  });

  it('resolves with no value and leaves the event unchanged', async () => {
    const before = structuredClone(event);
    await expect(communityAudit.record(event)).resolves.toBeUndefined();
    expect(event).toEqual(before);
  });

  it('writes nothing to the standard output or error streams', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await communityAudit.record(event);
      expect(out).not.toHaveBeenCalled();
      expect(err).not.toHaveBeenCalled();
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });

  it('has no member that holds events', () => {
    expect(Object.keys(communityAudit)).toEqual(['record']);
  });
});

describe('the Community coordinator', () => {
  const request = { principal: LOCAL_IDENTITY.principal, sourceId: 'source-a', limits: { userConcurrency: 2, sourceConcurrency: 32, queueWaitMs: 50 }, role: 'data' as const, leaseTtlMs: 60_000 };

  it('is the read slots: a third read of one person waits, and is refused as busy when no slot frees', async () => {
    const { coordinator } = communitySeams();
    const held = await Promise.all([coordinator.acquireRead(request), coordinator.acquireRead(request)]);
    expect(held.map((admission) => admission.status)).toEqual(['granted', 'granted']);
    await expect(coordinator.acquireRead(request)).resolves.toEqual({ status: 'busy' });
    for (const admission of held) if (admission.status === 'granted') await admission.lease.release();
  });

  it('gives each set of seams slots of its own', async () => {
    const first = communitySeams().coordinator;
    const held = await Promise.all([first.acquireRead(request), first.acquireRead(request)]);
    await expect(communitySeams().coordinator.acquireRead(request)).resolves.toMatchObject({ status: 'granted' });
    for (const admission of held) if (admission.status === 'granted') await admission.lease.release();
  });
});

describe('the Community Ask classifier', () => {
  it('says it is not available in this edition, answers the cause unavailable, and is the classifier of the Community seams', async () => {
    expect(communityAskClassifier.availability()).toEqual({ available: false, reason: 'not_in_this_edition' });
    expect(communitySeams().askClassifier).toBe(communityAskClassifier);
    expect(await communityAskClassifier.classify({ sourceId: 'demo', question: 'anything', actorId: 'a', actorRole: 'investigator', traceId: 't' }, new AbortController().signal)).toEqual({ ok: false, cause: 'unavailable' });
  });
});

describe('the seams of a gate', () => {
  it('require the durable writer of reads: a seam without one does not type-check, so no read can fall back to a queued sink', () => {
    const { policy, coordinator, audit } = communitySeams();
    // @ts-expect-error readAudit is required
    const missing: import('./seams.js').Seams = { policy, coordinator, audit };
    expect(missing.readAudit).toBeUndefined();
  });
});

describe('the Community evidence pack store', () => {
  const input = { packId: 'p-1', investigationId: 'i-1', sourceId: 'a', createdBy: 'u', createdAtUtc: '2026-12-10T10:00:00Z', sha256: 'a'.repeat(64), sourceIdentityHash: 'c'.repeat(64), policyVersion: '7' };

  it('says it is not in this edition and rejects append, read and list with the error class, storing nothing', async () => {
    expect(communityEvidencePacks.availability()).toEqual({ available: false, reason: 'not-in-this-edition' });
    await expect(communityEvidencePacks.append(input, [new Uint8Array(1)])).rejects.toMatchObject({ name: 'EvidenceUnavailableError', reason: 'not-in-this-edition' });
    await expect(communityEvidencePacks.read('p-1')).rejects.toMatchObject({ reason: 'not-in-this-edition' });
    await expect(communityEvidencePacks.readRecord('p-1')).rejects.toMatchObject({ reason: 'not-in-this-edition' });
    await expect(communityEvidencePacks.list({ limit: 10 })).rejects.toMatchObject({ reason: 'not-in-this-edition' });
  });

  it('is the default of the Community seams', () => {
    expect(communitySeams().evidencePacks).toBe(communityEvidencePacks);
  });
});
