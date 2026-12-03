import { ERROR_CODES } from '@neburyx/contracts';

const KNOWN: ReadonlySet<string> = new Set(ERROR_CODES);

/** The library code of a gate code: lowercase and hyphenated (`NOT_FOUND` is `not-found`), so a missing and an inaccessible source are one code. */
const libraryCodeOf = (code: string): string => code.toLowerCase().replaceAll('_', '-');

/** The library code of a refusal the gate gives back as a value, or `refused` when its code is not one of the gate's. */
export function refusalCodeOf(refusal: { readonly code?: unknown }): string {
  return typeof refusal.code === 'string' && KNOWN.has(refusal.code) ? libraryCodeOf(refusal.code) : 'refused';
}

/**
 * The library code of an error a capability threw, or undefined when it is not one of the gate's: a gate error is recognised by its `code` member being a code of the gate (this package cannot import the service's class),
 * and any other error is an unexpected failure whose text is never carried.
 */
export function thrownGateCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const { code } = error;
  return typeof code === 'string' && KNOWN.has(code) ? libraryCodeOf(code) : undefined;
}
