import type { ReactNode } from 'react';
import type { ApiClient } from '../api/client.js';
import { FailureNotice } from '../failure-notice.js';
import { TRY_AGAIN } from '../investigations/messages.js';
import { maskSwitchOf } from '../mask/mask-switch.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';

/** The notice of a masking change that could not be read, with its retry; nothing otherwise. The canvas holds no item read with the other setting, so this is the way back to it. */
export function useMaskFailureNotice(client: ApiClient): ReactNode | undefined {
  const maskSwitch = maskSwitchOf(useClientState(), client);
  const read = useStoreSelector(maskSwitch.status, (current) => current);
  if (read.kind !== 'failed') return undefined;
  return (
    <div role="group" aria-label="Masking change failed">
      <FailureNotice failure={read.failure} />
      <button type="button" className="secondary" onClick={maskSwitch.retry}>
        {TRY_AGAIN}
      </button>
    </div>
  );
}
