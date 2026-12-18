import type { LastTest } from '@neburyx/contracts';
import { READ_ONLY_WORDS } from '../sources/copy.js';
import { SELECTED_PREFIX } from './copy.js';

/**
 * What the evidence panel says of the source's access, from the last test of the source and nothing else: the check that was made when the login was inspected or probed, and the plain
 * "not verified" when it was not (a Community Neo4j reports no privileges) or when the source was never tested. It never says read-only for a login that was not shown to be.
 */
export function readOnlyText(lastTest: Pick<LastTest, 'readOnlyCheck' | 'loginCanWrite'> | null | undefined): string {
  if (lastTest === null || lastTest === undefined || lastTest.readOnlyCheck === 'not-verified') return 'Source read-only: not verified';
  if (lastTest.loginCanWrite === true) return 'Source login can write';
  if (lastTest.loginCanWrite !== false) return 'Source read-only: not verified';
  return `Source is read-only · ${READ_ONLY_WORDS[lastTest.readOnlyCheck].toLowerCase()}`;
}

/** The line under the panel's heading: the same state, led by the relationship being the selected one when it is. */
export function readOnlyLine(lastTest: Pick<LastTest, 'readOnlyCheck' | 'loginCanWrite'> | null | undefined, selected: boolean): string {
  const text = readOnlyText(lastTest);
  return selected ? `${SELECTED_PREFIX}${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;
}
