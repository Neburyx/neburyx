import type { MeResponse } from '@neburyx/contracts';
import { peopleSignIn } from '../session/identity-mode.js';

export const ROLE_NAMES: Readonly<Record<NonNullable<MeResponse['principal']['role']>, string>> = { administrator: 'Administrator', investigator: 'Investigator', viewer: 'Viewer' };

/** The person to show by name: only where people sign in. */
export function signedInPerson(me: MeResponse | undefined): MeResponse['principal'] | undefined {
  return peopleSignIn(me?.identityMode) ? me?.principal : undefined;
}

/** The first letters of the first and the last word of a name. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/);
  const firstOf = (word: string | undefined): string => Array.from(word ?? '')[0] ?? '';
  return `${firstOf(words[0])}${words.length > 1 ? firstOf(words.at(-1)) : ''}`.toUpperCase();
}

/** A person who may explore and neither save nor export: what the workspace shows them is kept in the browser only. */
export function isViewOnly(me: MeResponse | undefined): boolean {
  return me !== undefined && !me.capabilities.includes('save') && !me.capabilities.includes('export');
}
