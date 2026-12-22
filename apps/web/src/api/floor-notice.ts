import { MASK_FLOOR_HEADER } from '@neburyx/contracts';
import type { Fetcher } from './client.js';

/** Says so when the server answers under the policy's masking floor. It states that in a header: nothing is read from the content of an answer, which holds data of the source and of saved documents. */
export function noticingMaskFloor(transport: Fetcher, onMaskFloor: (() => void) | undefined): Fetcher {
  if (onMaskFloor === undefined) return transport;
  return async (input, init) => {
    const response = await transport(input, init);
    if (response.headers.get(MASK_FLOOR_HEADER) === 'policy') {
      // told once the answer has been read, so that whoever asked has it before what was read without the mask is dropped
      void response
        .clone()
        .arrayBuffer()
        .then(() => setTimeout(onMaskFloor, 0))
        .catch(() => undefined);
    }
    return response;
  };
}
