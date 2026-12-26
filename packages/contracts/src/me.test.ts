import { describe, expect, it } from 'vitest';
import { meResponseSchema } from './me.js';

const valid = {
  principal: { id: '0192f000-0000-7000-8000-000000000001', displayName: 'Local workspace', role: 'administrator' },
  capabilities: ['explore', 'save', 'export', 'ai', 'viewSensitive', 'manageUsers'],
  edition: 'community',
  identityMode: 'none',
  sources: [],
};

describe('meResponseSchema', () => {
  it('accepts the local principal with no sources and one permitted source', () => {
    expect(meResponseSchema.safeParse(valid).success).toBe(true);
    expect(meResponseSchema.safeParse({ ...valid, sources: [{ sourceId: 'fincrime', viewSensitive: false, maskedByPolicy: false, canReveal: false, synthetic: true }] }).success).toBe(true);
  });

  it('accepts a person with no capability', () => {
    expect(meResponseSchema.safeParse({ ...valid, capabilities: [] }).success).toBe(true);
  });

  it.each([
    ['an unknown edition', { ...valid, edition: 'free' }],
    ['an unknown identity mode', { ...valid, identityMode: 'password' }],
    ['an unknown role', { ...valid, principal: { ...valid.principal, role: 'unlisted' } }],
    ['an id that is not a UUID', { ...valid, principal: { ...valid.principal, id: 'local' } }],
    ['an empty display name', { ...valid, principal: { ...valid.principal, displayName: '' } }],
    ['a field it does not define', { ...valid, preferences: {} }],
    ['a capability it does not know', { ...valid, capabilities: ['explore', 'teleport'] }],
    ['no capabilities field', { principal: valid.principal, edition: valid.edition, identityMode: valid.identityMode, sources: valid.sources }],
    ['a source without its flags', { ...valid, sources: [{ sourceId: 'fincrime' }] }],
  ])('rejects %s', (_name, value) => {
    expect(meResponseSchema.safeParse(value).success).toBe(false);
  });
});

describe('what a source of /v1/me says of the person', () => {
  const source = { sourceId: 'fincrime', viewSensitive: false, maskedByPolicy: false, canReveal: false, synthetic: true };
  const listed = (extra: object) => meResponseSchema.safeParse({ ...valid, sources: [{ ...source, ...extra }] });
  const tag = 'a'.repeat(43);

  it('takes a text of the allowance, a text of the source and whether it may be kept', () => {
    expect(listed({ allowanceTag: tag, sourceTag: tag, reusable: true }).success).toBe(true);
    expect(listed({ reusable: false }).success).toBe(true);
  });

  it('adds no field with no sign-in', () => {
    expect(Object.keys(meResponseSchema.parse({ ...valid, sources: [source] }).sources[0] ?? {})).toEqual(Object.keys(source));
  });

  it.each([
    ['an allowance text that is a name', { allowanceTag: 'investigator' }],
    ['a source text of another length', { sourceTag: `${tag}a` }],
    ['a flag that is not yes or no', { reusable: 'yes' }],
  ])('rejects %s', (_name, extra) => {
    expect(listed(extra).success).toBe(false);
  });
});
