import { AsyncLocalStorage } from 'node:async_hooks';
import { AppError } from '../errors.js';
import { carryRevealPermit } from '../masking/reveal-permit.js';
import type { Principal } from './seams.js';

/** The person as they are now; it refuses when they can no longer act. */
export type PersonNow = () => Promise<Principal>;

const working = new AsyncLocalStorage<PersonNow>();

const accessOf = ({ role, grantsVersion, grants }: Principal): string => JSON.stringify([role, grantsVersion ?? null, (grants ?? []).map((grant) => [grant.sourceId, grant.viewSensitive]).sort()]);

/**
 * The person of work that outlives its request, as `read` gives them now: refused once they can no longer act, their role or grants are no longer those the work was started with, or they cannot be read. A refusal stands:
 * whatever holds this function never gets the person again, even when their access is put back.
 */
export function unchangedPerson(started: Principal, read: (principalId: string) => Promise<Principal | undefined>): PersonNow {
  let lost = false;
  return async () => {
    const person = lost
      ? undefined
      : await read(started.id).catch((error: unknown) => {
          lost = true;
          throw error;
        });
    lost ||= person === undefined || accessOf(person) !== accessOf(started);
    if (lost || person === undefined) throw new AppError('ACCESS_DENIED');
    return carryRevealPermit(started, person);
  };
}

/** Runs work that outlives its request: every gate read it starts is made for the person as `person` gives them at that read, whatever person the code asking for it still holds. */
export function asWorkFor<T>(person: PersonNow, work: () => T): T {
  return working.run(person, work);
}

/** Whether a read the policy could not answer for ends as a fault: where the caller asks for it, and always in work that outlives its request, which records no refusal that nobody decided. */
export const faultsWhenUnanswered = (asked: 'fault' | undefined): boolean => asked === 'fault' || working.getStore() !== undefined;

/** For a read the application makes as itself on behalf of such work: refused as the work's own reads would be. Outside such work there is no one to ask about. */
export async function checkWorkPerson(): Promise<void> {
  await working.getStore()?.();
}

/** Who a gate read is made for: the person asked for, or, inside `asWorkFor`, that same person as they are now. */
export async function personOfRead(asked: Principal): Promise<Principal> {
  const person = working.getStore();
  if (person === undefined) return asked;
  const now = await person();
  if (now.id !== asked.id) throw new AppError('ACCESS_DENIED');
  return now;
}
