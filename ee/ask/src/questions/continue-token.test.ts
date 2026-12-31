import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ASK_CONTINUE_LIFETIME_MS } from '@neburyx/contracts';
import { canonicalText } from './canonical.js';
import { issueContinueToken, openContinueToken, verifyContinueToken, type ContinueBinding } from './continue-token.js';

const sign = (text: string): string => createHmac('sha256', 'a-key').update(text).digest('hex');
const ACCESS = { policyVersion: 'investigator.g1.s0.m0', sourceIdentity: 'first-identity' };
const BINDING: ContinueBinding = { principalId: 'p-1', sourceId: 'demo', intent: 'shared', definition: 'd-1', entities: { id: 'A~1', other: 'B' }, mask: false, access: ACCESS };
const NOW = 1_800_000_000_000;

describe('the Continue token', () => {
  const token = issueContinueToken(sign, BINDING, NOW);

  it('is the expiry, the print of the definition and the signature, and verifies for the same binding until it expires, more than once', () => {
    expect(token).toMatch(/^[0-9]{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/);
    expect(token.startsWith(`${NOW + ASK_CONTINUE_LIFETIME_MS}.`)).toBe(true);
    expect(verifyContinueToken(sign, token, BINDING, NOW + 1)).toBe(true);
    expect(verifyContinueToken(sign, token, BINDING, NOW + 1000)).toBe(true);
    expect(verifyContinueToken(sign, token, { ...BINDING, entities: { other: 'B', id: 'A~1' } }, NOW + 1)).toBe(true);
  });

  it.each([
    ['another person', { principalId: 'p-2' }],
    ['another source', { sourceId: 'other' }],
    ['another intent', { intent: 'byId' }],
    ['another definition of the intent', { definition: 'd-2' }],
    ['other entities', { entities: { id: 'A-2', other: 'B' } }],
    ['an entity less', { entities: { id: 'A~1' } }],
    ['the other mask', { mask: true }],
    ['another grant of access', { access: { ...ACCESS, policyVersion: 'investigator.g2.s0.m0' } }],
    ['another role', { access: { ...ACCESS, policyVersion: 'viewer.g1.s0.m0' } }],
    ['a source that was removed', { access: { ...ACCESS, sourceIdentity: '' } }],
    ['a source that was re-pointed', { access: { ...ACCESS, sourceIdentity: 'second-identity' } }],
  ])('does not verify for %s', (_name, over) => {
    expect(verifyContinueToken(sign, token, { ...BINDING, ...over }, NOW + 1)).toBe(false);
  });

  it('does not verify when it has expired, when its expiry was moved, when altered or malformed, or when it was issued for a longer life than the lifetime', () => {
    expect(verifyContinueToken(sign, token, BINDING, NOW + ASK_CONTINUE_LIFETIME_MS)).toBe(false);
    expect(verifyContinueToken(sign, token, BINDING, NOW + ASK_CONTINUE_LIFETIME_MS + 1)).toBe(false);
    const [expiry = '', print = '', signature = ''] = token.split('.');
    const flipped = (text: string): string => text.replace(/.$/, text.endsWith('0') ? '1' : '0');
    for (const altered of [`${Number(expiry) + 1}.${print}.${signature}`, `${expiry}.${flipped(print)}.${signature}`, `${expiry}.${print}.${flipped(signature)}`]) expect(verifyContinueToken(sign, altered, BINDING, NOW + 1), altered).toBe(false);
    for (const bad of ['', 'x', signature, `${expiry}.`, `${expiry}.${signature}`, `.${print}.${signature}`, `${expiry}.${print}.${signature.toUpperCase()}`, `${expiry}.${print}.${signature}0`, `-1.${print}.${signature}`]) expect(verifyContinueToken(sign, bad, BINDING, NOW + 1), bad).toBe(false);
    const far = NOW + 10 * ASK_CONTINUE_LIFETIME_MS;
    const longLived = `${far}.${print}.${sign(canonicalText(['ask-continue', 2, 'p-1', 'demo', 'shared', print, { id: 'A~1', other: 'B' }, false, ACCESS.policyVersion, ACCESS.sourceIdentity, far]))}`;
    expect(verifyContinueToken(sign, longLived, BINDING, NOW + 1)).toBe(false);
  });

  it('is shown to be the person’s own without the definition, which it then tells apart', () => {
    const { definition, ...owner } = BINDING;
    const issuedFor = openContinueToken(sign, token, owner, NOW + 1);
    expect([issuedFor?.(definition), issuedFor?.('d-2')]).toEqual([true, false]);
    for (const over of [{ principalId: 'p-2' }, { mask: true }, { access: { ...ACCESS, policyVersion: 'viewer.g1.s0.m0' } }, { access: { ...ACCESS, sourceIdentity: '' } }]) expect(openContinueToken(sign, token, { ...owner, ...over }, NOW + 1)).toBeUndefined();
    expect(openContinueToken(sign, token, owner, NOW + ASK_CONTINUE_LIFETIME_MS)).toBeUndefined();
  });

  it('does not verify when it was signed with no record of the access it was made under', () => {
    const expiry = NOW + 1000;
    const print = token.split('.')[1] ?? '';
    const before = `${expiry}.${print}.${sign(canonicalText(['ask-continue', 2, 'p-1', 'demo', 'shared', print, { id: 'A~1', other: 'B' }, false, expiry]))}`;
    expect(verifyContinueToken(sign, before, BINDING, NOW + 1)).toBe(false);
  });

  it('is made with another key only by that key', () => {
    const other = (text: string): string => createHmac('sha256', 'another-key').update(text).digest('hex');
    expect(verifyContinueToken(other, token, BINDING, NOW + 1)).toBe(false);
  });

  it('holds no entity text', () => {
    expect(token).not.toContain('A~1');
  });
});
