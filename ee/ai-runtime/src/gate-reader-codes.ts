import { ERROR_CODES } from '@neburyx/contracts';

const KNOWN: ReadonlySet<string> = new Set(ERROR_CODES);

/** The codes the gate gives for a request it declines or a caller it does not serve; every other code of the gate is a failure of the read. */
const REFUSALS: ReadonlySet<string> = new Set([
  'NOT_FOUND',
  'ACCESS_DENIED',
  'CONFLICT',
  'CONFLICTED_VIEW_VERSION',
  'INVALID_REQUEST',
  'SOURCE_MISMATCH',
  'ASK_UNSUPPORTED',
  'ASK_INTENT_INVALID',
  'RATE_LIMITED',
  'SOURCE_BUSY',
  'CURSOR_INVALIDATED',
  'EVIDENCE_NOT_AVAILABLE',
  'QUERY_BUDGET_EXCEEDED',
]);

const libraryCodeOf = (code: string): string => code.toLowerCase().replaceAll('_', '-');

/** What a code of the gate is to the reader: a refusal, or a failure carrying the code (an internal error carries none, so no cause leaks). */
export function outcomeOfGateCode(code: unknown): { readonly status: 'refused' | 'failed'; readonly code: string } {
  if (typeof code !== 'string' || !KNOWN.has(code)) return { status: 'refused', code: 'refused' };
  if (REFUSALS.has(code)) return { status: 'refused', code: libraryCodeOf(code) };
  return { status: 'failed', code: code === 'INTERNAL_ERROR' ? 'unavailable' : libraryCodeOf(code) };
}

/** The gate code of an error a capability threw, or undefined when it is not one of the gate's (this package cannot import the service's class, so it is recognised by its `code` member). */
export function thrownGateCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const { code } = error;
  return typeof code === 'string' && KNOWN.has(code) ? code : undefined;
}
