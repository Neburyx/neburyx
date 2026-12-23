import { createHmac, timingSafeEqual } from 'node:crypto';
import type { LinkOutcome, SignedLink } from '@neburyx/contracts';

const VERSION = 'neburyx-link-v1';
const SHORTEST_SECRET_BYTES = 32;
/** Unsigned decimal digits with no leading zero: one spelling for each number. */
const DECIMAL = /^(0|[1-9]\d*)$/;
/** 32 bytes as unpadded base64url; the last character holds four bits, so only these spell them one way. */
const SIGNATURE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
/** A control character, or half of a surrogate pair: with the `u` flag a whole pair is one code point and no match. */
const NOT_SIGNABLE = /[\u0000-\u001f\u007f-\u009f]|\p{Surrogate}/u;

/** What a signature covers: the parts of a link, each as the address holds it once decoded. */
export interface LinkParts {
  readonly sourceId: string;
  readonly entityType: string;
  readonly stableId: string;
  readonly caseRef?: string | undefined;
  /** Unix time in seconds, in decimal digits. */
  readonly expires: string;
}

/** Each field carries its length in bytes, so no choice of values reads as two different links. */
export function signedTextOf({ sourceId, entityType, stableId, caseRef = '', expires }: LinkParts): string {
  return VERSION + [sourceId, entityType, stableId, caseRef, expires].map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}`).join('');
}

const macOf = (parts: LinkParts, secret: Buffer): Buffer => createHmac('sha256', secret).update(signedTextOf(parts), 'utf8').digest();

export const signatureOf = (parts: LinkParts, secret: Buffer): string => macOf(parts, secret).toString('base64url');

/** Whether no part holds what a signed link may not: a control character or half of a surrogate pair. */
export const isSignable = ({ sourceId, entityType, stableId, caseRef = '' }: Omit<LinkParts, 'expires'>): boolean => [sourceId, entityType, stableId, caseRef].every((value) => !NOT_SIGNABLE.test(value));

/** Whether a link was signed with this secret and has not run out. The signature is judged first, so only a genuine link is ever called expired. */
export function checkSignedLink(link: SignedLink, secret: Buffer, at: Date): LinkOutcome {
  const { sourceId, entityType, stableId, caseRef, expires, signature } = link;
  if (expires === undefined || signature === undefined || !SIGNATURE.test(signature) || !DECIMAL.test(expires) || !Number.isSafeInteger(Number(expires))) return 'not-valid';
  if (!isSignable({ sourceId, entityType, stableId, caseRef })) return 'not-valid';
  if (!timingSafeEqual(macOf({ sourceId, entityType, stableId, caseRef, expires }, secret), Buffer.from(signature, 'base64url'))) return 'not-valid';
  return at.getTime() >= Number(expires) * 1000 ? 'expired' : 'accepted';
}

/** The secret from the variable `links.secret_env` names; undefined when it is unset or is not base64 of 32 bytes or more, with no second spelling. */
export function readLinkSecret(variable: string, environment: Readonly<Record<string, string | undefined>>): Buffer | undefined {
  const text = environment[variable];
  if (text === undefined || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return undefined;
  const bytes = Buffer.from(text, 'base64');
  const canonical = bytes.toString('base64');
  if (text !== canonical && text !== canonical.replace(/=+$/, '')) return undefined;
  return bytes.length >= SHORTEST_SECRET_BYTES ? bytes : undefined;
}
