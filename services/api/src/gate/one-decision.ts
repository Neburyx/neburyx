import { AsyncLocalStorage } from 'node:async_hooks';
import { AppError } from '../errors.js';
import { viewChanged } from './planned-from.js';
import type { PlannedFrom } from './types.js';

/** For each source, the decision the work was first made under: its version and what it hides. */
const held = new AsyncLocalStorage<Map<string, PlannedFrom>>();

/** Runs work whose answer must be of one access: every read it makes of a source is made under the decision of its first. */
export function underOneDecision<T>(work: () => T): T {
  return held.run(new Map(), work);
}

/** Keeps the decision a read of the source is made under, or refuses one that differs from the kept one as `CONFLICT`, `read-access-changed`. Outside `underOneDecision` nothing is kept. */
export function holdDecision(sourceId: string, { restriction, policyVersion }: PlannedFrom): void {
  const decisions = held.getStore();
  if (decisions === undefined) return;
  const first = decisions.get(sourceId);
  if (first === undefined) decisions.set(sourceId, { restriction, policyVersion });
  else if (viewChanged(first, { restriction, policyVersion })) throw new AppError('CONFLICT', { reason: 'read-access-changed' });
}
