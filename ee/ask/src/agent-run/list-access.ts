import { storedCopyOf, type ExtensionRequest, type StoredElements } from '@neburyx/contracts';
import type { RunRow } from './model.js';
import { readableKeys } from './result.js';
import { hidesTypes } from './status.js';

/** The keys of a stored list the person may be told of now, and whether a type of its source is hidden from them: a figure that cannot be counted again from the keys is then not theirs. */
export interface ListKeys {
  readonly readable: ReadonlySet<string>;
  readonly restricted: boolean;
}

/** The code an answer of the host or of the gate carries; an error with none is one the gate could not answer at all. */
export const codeOf = (error: unknown): unknown => (typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined);

const named = ({ entities, relationships }: StoredElements): boolean => entities.length + relationships.length > 0;

/**
 * Reads a list's keys through the gate for the person, only under the access `policyVersion` names. Where their access hides a type every key is checked as one request and one that names no element, or does not come back, is left out; a
 * check that cannot finish rejects with why. Else the keys are read in the chunks of `readableKeys`, through `reader` where the caller gives one. `source-changed` where the source was removed or re-pointed since the caller found it as it was.
 */
export async function listKeysNow(request: ExtensionRequest, list: Pick<RunRow, 'investigationId' | 'sourceId' | 'mask' | 'policyVersion'>, keys: readonly string[], reader: ExtensionRequest = request): Promise<ListKeys | 'source-changed'> {
  if (request.checkStored === undefined) throw new Error('the request has no check of stored copies');
  const held = keys.map((key) => ({ key, copy: storedCopyOf(key, list.sourceId) }));
  const checked = await request.checkStored({ investigationId: list.investigationId, sourceId: list.sourceId, madeUnder: list.policyVersion, rejectUnfinished: true }, held.map(({ copy }) => copy));
  if (checked.sourceChanged) return 'source-changed';
  if (!checked.restricted) return { restricted: hidesTypes(request, list.sourceId), readable: await readableKeys(reader, list, keys) };
  return { restricted: true, readable: new Set(held.filter(({ copy }, at) => named(copy) && checked.copies[at] === 'checked').map(({ key }) => key)) };
}
