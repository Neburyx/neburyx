import { timingSafeEqual } from 'node:crypto';
import { LOOKUP_APPROVAL_MINUTES } from '@neburyx/contracts';
import { canonicalJson } from '../gate/cursor/binding.js';

/** The label the signature covers. It is this approval's own, so the token is never valid as an assistant confirmation, a choice or a continue token, and none of those is valid here. */
const LABEL = 'lookup-approval';
export const APPROVAL_LIFETIME_MS = LOOKUP_APPROVAL_MINUTES * 60_000;
/** Approvals one person may have outstanding; a further one uses up the oldest. */
export const MAX_OUTSTANDING_APPROVALS = 5;
const SEGMENT = /^[A-Za-z0-9_-]+$/;
const HEX = /^[0-9a-f]{64}$/;

/** What an approval is bound to. It holds no looked-up value: the payload is in it only as its hash, the destination only as its identifier and the hash of its configuration entry. */
export interface Approval {
  readonly approvalId: string;
  readonly actorId: string;
  readonly investigationId: string;
  readonly sourceId: string;
  readonly entityType: string;
  /** The reference of the subject exactly as the lookup was prepared for it. */
  readonly stableId: string;
  readonly destinationId: string;
  readonly mask: boolean;
  readonly payloadHash: string;
  readonly destinationDigest: string;
  /** The person's access on the source and which source its id named (`sourceMarkOf`) when the approval was made. One issued before these were recorded has neither, and lapses for a signed-in person. */
  readonly policyVersion?: string;
  readonly sourceMark?: string;
}

const signedText = (expiresAtMs: number, payload: string): string => canonicalJson([LABEL, 1, expiresAtMs, payload]);

/** Which source an approval was made for, keyed: the token is readable by whoever holds it, and the identity is made from the source's address. */
export const sourceMarkOf = (sign: (text: string) => string, sourceIdentity: string): string => sign(JSON.stringify(['lookup-source', sourceIdentity]));

/** The token the person holds: when it expires, the approval as plain text of its own alphabet, and the signature of both. */
export function issueApproval(sign: (text: string) => string, approval: Approval, now: number): { readonly token: string; readonly expiresAtMs: number } {
  const expiresAtMs = now + APPROVAL_LIFETIME_MS;
  const payload = Buffer.from(JSON.stringify(approval), 'utf8').toString('base64url');
  return { token: `${expiresAtMs}.${payload}.${sign(signedText(expiresAtMs, payload))}`, expiresAtMs };
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** An approval whose signature holds and whose expiry is one this copy could have issued, and when it expires; whether that is past is for the caller to say. Anything else is undefined. The signature is compared in constant time. */
export function openApproval(sign: (text: string) => string, token: string, now: number): { readonly approval: Approval; readonly expiresAtMs: number } | undefined {
  const [expiry = '', payload = '', signature = '', ...rest] = token.split('.');
  const expiresAtMs = Number(expiry);
  if (rest.length > 0 || !Number.isSafeInteger(expiresAtMs) || expiresAtMs > now + APPROVAL_LIFETIME_MS || !SEGMENT.test(payload)) return undefined;
  const expected = Buffer.from(sign(signedText(expiresAtMs, payload)), 'utf8');
  const given = Buffer.from(signature, 'utf8');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const record = parsed as Record<string, unknown>;
    const { approvalId, actorId, investigationId, sourceId, entityType, stableId, destinationId, mask, payloadHash, destinationDigest, policyVersion, sourceMark } = record;
    if (![approvalId, actorId, investigationId, sourceId, entityType, stableId, destinationId].every(isText) || typeof mask !== 'boolean') return undefined;
    if (typeof payloadHash !== 'string' || !HEX.test(payloadHash) || typeof destinationDigest !== 'string' || !HEX.test(destinationDigest)) return undefined;
    const access = { ...(isText(policyVersion) ? { policyVersion } : {}), ...(isText(sourceMark) ? { sourceMark } : {}) };
    return { approval: { approvalId: approvalId as string, actorId: actorId as string, investigationId: investigationId as string, sourceId: sourceId as string, entityType: entityType as string, stableId: stableId as string, destinationId: destinationId as string, mask, payloadHash, destinationDigest, ...access }, expiresAtMs };
  } catch {
    return undefined;
  }
}
