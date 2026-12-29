import { createHash, timingSafeEqual } from 'node:crypto';
import { ASK_CONTINUE_LABEL, ASK_CONTINUE_LIFETIME_MS, ASK_CONTINUE_TOKEN_PATTERN, type AskEntities } from '@neburyx/contracts';
import { canonicalText } from './canonical.js';
import type { ItemAccess } from './item-access.js';

export interface ContinueBinding {
  readonly principalId: string;
  readonly sourceId: string;
  readonly intent: string;
  /** A fingerprint of the intent's definition in the folder, so a token does not outlive a change of what the intent runs. */
  readonly definition: string;
  readonly entities: AskEntities;
  readonly mask: boolean;
  readonly access: ItemAccess;
  /** Of a token of the assistant: the investigation it was issued in, so a thread of another investigation of the same source cannot use it; Ask's own token binds none. */
  readonly investigationId?: string;
}

/** Who a token is for and what it asks: everything it binds that is known without reading anything saved. */
export type ContinueOwner = Omit<ContinueBinding, 'definition'>;

/** The name a token gives the definition it was issued for. The token shows it, so that the signature can be checked before the definition is read. */
const printOf = (definition: string): string => createHash('sha256').update(definition, 'utf8').digest('hex');

const textOf = (owner: ContinueOwner, print: string, expiresAtMs: number): string =>
  canonicalText([ASK_CONTINUE_LABEL, 2, owner.principalId, owner.sourceId, owner.intent, print, owner.entities, owner.mask, owner.access.policyVersion, owner.access.sourceIdentity, ...(owner.investigationId === undefined ? [] : [owner.investigationId]), expiresAtMs]);

/** A token that lets the person continue one answer that stopped as heavy: when it expires, the print of the definition and the HMAC of what it binds, made with the application's signing capability. It holds nothing of the question and is stored nowhere. */
export function issueContinueToken(sign: (text: string) => string, binding: ContinueBinding, now: number): string {
  const expiresAtMs = now + ASK_CONTINUE_LIFETIME_MS;
  const print = printOf(binding.definition);
  return `${expiresAtMs}.${print}.${sign(textOf(binding, print, expiresAtMs))}`;
}

/**
 * A token shown to be the signature of this person, source, question, masking and access, and not expired; an expiry further ahead than the lifetime was not issued here. The signature is compared in constant time. It gives whether a
 * definition is the one the token was issued for, so that the caller reads the definition only for a token that holds; anything else is undefined.
 */
export function openContinueToken(sign: (text: string) => string, token: string, owner: ContinueOwner, now: number): ((definition: string) => boolean) | undefined {
  if (!ASK_CONTINUE_TOKEN_PATTERN.test(token)) return undefined;
  const [expiry = '', print = '', signature = ''] = token.split('.');
  const expiresAtMs = Number(expiry);
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= now || expiresAtMs > now + ASK_CONTINUE_LIFETIME_MS) return undefined;
  const expected = Buffer.from(sign(textOf(owner, print, expiresAtMs)), 'utf8');
  const given = Buffer.from(signature, 'utf8');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined;
  return (definition) => printOf(definition) === print;
}

/** Whether a token is the signature of exactly this binding and has not expired. */
export function verifyContinueToken(sign: (text: string) => string, token: string, binding: ContinueBinding, now: number): boolean {
  return openContinueToken(sign, token, binding, now)?.(binding.definition) === true;
}
