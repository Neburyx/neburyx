import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CookieKind } from './cookies.js';

const LABELS: Record<CookieKind, string> = { session: 'neburyx.session.v1', preSession: 'neburyx.presession.v1' };

export function sameText(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** What the page must send back in a header: it can be read only by the origin that was given it, and follows from the cookie alone. */
export function proofOf(kind: CookieKind, cookieValue: string): string {
  return createHmac('sha256', cookieValue).update(LABELS[kind]).digest('base64url');
}

export function isProofOf(kind: CookieKind, cookieValue: string, presented: unknown): boolean {
  return typeof presented === 'string' && sameText(presented, proofOf(kind, cookieValue));
}
