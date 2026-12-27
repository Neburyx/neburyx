import type { ElementRefs } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { judge } from './gate.js';
import { askedOnce, heldAccessOf } from './held-record.js';

const clipboardWrite = async (text: string): Promise<void> => {
  if (typeof navigator === 'undefined' || navigator.clipboard === undefined) throw new Error('no clipboard');
  await navigator.clipboard.writeText(text);
};

/** Puts text from a source on the clipboard once `allowed` says it may be; it fails where it may not be, or where the browser refuses. */
export async function writeAllowed(state: ClientState, text: string, allowed: () => Promise<boolean>, write?: (text: string) => Promise<void>): Promise<void> {
  if (!heldAccessOf(state).watched()) return (write ?? clipboardWrite)(text);
  const passed = allowed().then((may) => {
    if (!may) throw new Error('not allowed');
    return text;
  });
  // the write starts in the press, which a browser may require, and is given the text once it is allowed
  if (write !== undefined || typeof ClipboardItem === 'undefined' || navigator.clipboard === undefined) return (write ?? clipboardWrite)(await passed);
  const item = new ClipboardItem({ 'text/plain': passed.then((value) => new Blob([value], { type: 'text/plain' })) });
  try {
    await navigator.clipboard.write([item]);
  } finally {
    await passed;
  }
}

/** Whether text made of the loaded view may still leave the page: the record, read again, gives what it gave as the press was made, and where a type is restricted every item is still there. */
export async function mayCopyView(state: ClientState, client: ApiClient, sourceId: string | null, refs: ElementRefs, mask: boolean): Promise<boolean> {
  const made = askedOnce(state, sourceId);
  return (await judge(state, client, made, { refs, mask })).withheld === undefined;
}
