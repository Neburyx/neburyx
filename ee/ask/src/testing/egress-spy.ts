/** What the egress tests change about the two tracing guards for one turn; `runEgressTurn` sets it and puts it back, and the module replacements below read it. */
export interface EgressSpy {
  /** Called immediately before the library's clear of the tracing variables runs, each time it runs. */
  before: (() => void) | undefined;
  /** What the library's clear does: the real function, or nothing. */
  library: 'real' | 'bypass';
  /** What the product's clear does: the real function, or nothing. */
  product: 'real' | 'bypass';
}

export const egressSpy: EgressSpy = { before: undefined, library: 'real', product: 'real' };

// the wrappers only forward to the module's own functions, whose types they take as unknown, so the casts below restore the call shape and nothing else
type Clear = (...args: unknown[]) => void;

/**
 * The module of the library's guard with its clear wrapped: it calls `before`, then the real clear unless the test bypasses it.
 * The setting the product mirrors into the library (`applyTracingSetting`) is the library's second suppression: it keeps only the four variables an opt-in passes on, so it drops the verbose switch even for an operator who opted in.
 * A bypassed library does nothing there either, which is what "no suppression at all" means.
 */
export function wrapLibraryGuard<T extends { readonly clearTracingVariables: unknown; readonly applyTracingSetting: unknown }>(original: T): T {
  const real = original.clearTracingVariables as Clear;
  const realApply = original.applyTracingSetting as (...args: unknown[]) => unknown;
  return {
    ...original,
    applyTracingSetting: (...args: unknown[]): unknown => (egressSpy.library === 'real' ? realApply(...args) : { state: 'off', found: [], ignored: [], missing: [] }),
    clearTracingVariables: (...args: unknown[]): void => {
      egressSpy.before?.();
      if (egressSpy.library === 'real') real(...args);
    },
  };
}

/** The module of the product's guard with its exported clear bypassed when the test says so. The guard's own calls inside the module (`applyTracingSetting`) are not reached, which is why a test that bypasses it does not apply the host's setting. */
export function wrapProductGuard<T extends { readonly clearTracingVariables: unknown }>(original: T): T {
  const real = original.clearTracingVariables as Clear;
  return {
    ...original,
    clearTracingVariables: (...args: unknown[]): void => {
      if (egressSpy.product === 'real') real(...args);
    },
  };
}
