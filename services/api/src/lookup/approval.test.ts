import { describe, expect, it } from 'vitest';
import { createSigner } from '../ask/signing-key.js';
import { APPROVAL_LIFETIME_MS, issueApproval, openApproval, type Approval } from './approval.js';

const sign = createSigner(Buffer.alloc(32, 7));
const approval: Approval = { approvalId: 'a-1', actorId: 'u-1', investigationId: 'i-1', sourceId: 's-1', entityType: 'node_a', stableId: 'ref-1', destinationId: 'outside-one', mask: false, payloadHash: 'a'.repeat(64), destinationDigest: 'b'.repeat(64) };
const NOW = 1_000_000;

const readApproval = (sign: (text: string) => string, token: string, now: number): Approval | undefined => {
  const opened = openApproval(sign, token, now);
  return opened === undefined || opened.expiresAtMs <= now ? undefined : opened.approval;
};

describe('the lookup approval token', () => {
  it('reads back what was issued, on another copy with the same key, until it expires', () => {
    const { token, expiresAtMs } = issueApproval(sign, approval, NOW);
    expect(expiresAtMs).toBe(NOW + APPROVAL_LIFETIME_MS);
    expect(readApproval(createSigner(Buffer.alloc(32, 7)), token, NOW + 1000)).toEqual(approval);
    expect(readApproval(sign, token, expiresAtMs)).toBeUndefined();
    expect(readApproval(sign, token, expiresAtMs + 1)).toBeUndefined();
  });

  it('reads back the access and the source it was made under, which its signature covers', () => {
    const made = { ...approval, policyVersion: 'investigator.g1.s0.m0', sourceMark: 'c'.repeat(64) };
    const { token } = issueApproval(sign, made, NOW);
    expect(readApproval(sign, token, NOW)).toEqual(made);
    const [expiry = '', , signature = ''] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...made, policyVersion: 'investigator.g2.s0.m0' }), 'utf8').toString('base64url');
    expect(readApproval(sign, `${expiry}.${forged}.${signature}`, NOW)).toBeUndefined();
  });

  it('is refused under another key, when changed, truncated or given an expiry it was not issued with', () => {
    const { token } = issueApproval(sign, approval, NOW);
    expect(readApproval(createSigner(Buffer.alloc(32, 8)), token, NOW)).toBeUndefined();
    const [expiry = '', payload = '', signature = ''] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...approval, destinationId: 'other' }), 'utf8').toString('base64url');
    expect(readApproval(sign, `${expiry}.${forged}.${signature}`, NOW)).toBeUndefined();
    expect(readApproval(sign, `${Number(expiry) + APPROVAL_LIFETIME_MS}.${payload}.${signature}`, NOW)).toBeUndefined();
    expect(readApproval(sign, `${expiry}.${payload}`, NOW)).toBeUndefined();
    expect(readApproval(sign, `${token}.x`, NOW)).toBeUndefined();
    expect(readApproval(sign, '', NOW)).toBeUndefined();
  });

  it('has a label of its own: a signature of the same text under another label is not valid, and none of its fields is a value', () => {
    const { token } = issueApproval(sign, approval, NOW);
    const [expiry = '', payload = ''] = token.split('.');
    const otherLabel = sign(JSON.stringify(['assistant-confirmation', 1, Number(expiry), payload]));
    expect(readApproval(sign, `${expiry}.${payload}.${otherLabel}`, NOW)).toBeUndefined();
    expect(Object.keys(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as object).sort()).toEqual(['actorId', 'approvalId', 'destinationDigest', 'destinationId', 'entityType', 'investigationId', 'mask', 'payloadHash', 'sourceId', 'stableId']);
  });
});
