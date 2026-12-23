import { describe, expect, it } from 'vitest';
import { MAX_PATH_REFERENCE_LENGTH, MAX_STABLE_ID_LENGTH } from './entities.js';
import { MAX_CASE_REF_LENGTH } from './investigations.js';
import { buildOpenApiDocument } from './openapi.js';
import { linkCheckRequestSchema, linkCheckResponseSchema, MAX_LINK_EXPIRES_LENGTH, MAX_LINK_SIGNATURE_LENGTH, signedLinkSchema } from './links.js';

const LINK = { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1', expires: '1', signature: 'a' };

describe('the request of the check of a link', () => {
  it('is empty, or a link with an expiry, a signature or both', () => {
    const { signature, ...expiring } = LINK;
    const { expires, ...signed } = LINK;
    for (const request of [{}, LINK, expiring, signed, { ...LINK, caseRef: 'CASE-1' }]) expect(linkCheckRequestSchema.safeParse(request).success, JSON.stringify(request)).toBe(true);
    expect([signature, expires]).toEqual(['a', '1']);
  });

  it('is nothing else: no part of an unsigned link, no other key and no value that is empty', () => {
    for (const request of [{ sourceId: 'source-a' }, { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1' }, { ...LINK, other: 1 }, { ...LINK, caseRef: '' }, { ...LINK, stableId: '' }, { ...LINK, entityType: '' }]) {
      expect(linkCheckRequestSchema.safeParse(request).success, JSON.stringify(request)).toBe(false);
    }
  });

  it.each([
    ['sourceId', 64],
    ['entityType', MAX_STABLE_ID_LENGTH],
    ['stableId', MAX_PATH_REFERENCE_LENGTH],
    ['caseRef', MAX_CASE_REF_LENGTH],
    ['expires', MAX_LINK_EXPIRES_LENGTH],
    ['signature', MAX_LINK_SIGNATURE_LENGTH],
  ] as const)('takes a %s of %d characters and no more', (field, longest) => {
    expect(signedLinkSchema.safeParse({ ...LINK, [field]: '1'.repeat(longest) }).success).toBe(true);
    expect(signedLinkSchema.safeParse({ ...LINK, [field]: '1'.repeat(longest + 1) }).success).toBe(false);
  });
});

describe('the answer of the check of a link', () => {
  it('is one of three outcomes and nothing more', () => {
    for (const outcome of ['accepted', 'expired', 'not-valid']) expect(linkCheckResponseSchema.safeParse({ outcome }).success).toBe(true);
    expect(linkCheckResponseSchema.safeParse({ outcome: 'accepted', entity: 'A-1' }).success).toBe(false);
  });
});

describe('the published schema of the request', () => {
  it('requires an expiry or a signature of a request that is not empty, as the check does', () => {
    const schemas = buildOpenApiDocument().components.schemas as unknown as Record<string, { anyOf: { additionalProperties: boolean; required?: string[]; anyOf?: { required: string[] }[] }[] }>;
    const [empty, signed] = schemas['LinkCheckRequest']?.anyOf ?? [];
    expect([empty?.additionalProperties, empty?.required]).toEqual([false, undefined]);
    expect(signed?.required).toEqual(['sourceId', 'entityType', 'stableId']);
    expect(signed?.anyOf).toEqual([{ required: ['expires'] }, { required: ['signature'] }]);
  });
});
