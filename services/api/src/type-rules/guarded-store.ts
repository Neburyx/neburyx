import type { AppStore } from '../app-store.js';
import type { MappingModel } from '../mapping/model.js';
import { heldAsRecorded } from './against-record.js';

/** The store of a process that has someone sign in: what it writes about a source is written only while the recorded type rules of that source are those of `mapping`, read as it is at the write. */
export function guardedStoreOf(store: AppStore, mapping: MappingModel): AppStore {
  return {
    ...store,
    recordSourceCheck: (check, beforeWrite) => store.recordSourceCheck(check, beforeWrite, heldAsRecorded(mapping, check.report.sourceId)),
    markSourceUnchecked: (sourceId, reason, source) => store.markSourceUnchecked(sourceId, reason, source, heldAsRecorded(mapping, sourceId)),
    applyPingState: (change) => store.applyPingState(change, heldAsRecorded(mapping, change.sourceId)),
  };
}
