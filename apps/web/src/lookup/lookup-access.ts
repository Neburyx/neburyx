import { answeredData, type ShellData } from '../shell/shell-data.js';
import { derived, type ReadableStore } from '../state/store.js';

/** Whether the person may look something up outside. The server decides; this only locks what it would refuse. */
export interface LookupAccess {
  readonly allowed: ReadableStore<boolean>;
  /** Reads the person's record again, after the server refused what the record still allows. */
  readonly reread: () => void;
}

/** A lookup takes a value out of the product, as an export does. Until the record is read, and after a read of it that failed, the last answer stands. */
export function lookupAccessOf(shell: ReadableStore<ShellData>): LookupAccess {
  let allowed = true;
  return {
    allowed: derived(() => {
      const me = answeredData(shell.getState().me);
      if (me !== undefined) allowed = me.capabilities.includes('export');
      return allowed;
    }, [shell]),
    reread: () => shell.getState().reloadMe(),
  };
}
