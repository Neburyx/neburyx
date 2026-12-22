import { MASK_FLOOR_HEADER } from '@neburyx/contracts';
import type { Fetcher } from './client.js';

/**
 * The same answer, calling `settled` once its body has been read to the end, has broken off or has been given up by whoever reads it. The body is passed through and not read apart,
 * so a reader that gives up still stops it at the source.
 */
function followed(response: Response, settled: () => void): Response {
  if (response.body === null) {
    settled();
    return response;
  }
  const reader = response.body.getReader();
  // a cancel also ends the read that is waiting, so both reach the end
  let over = false;
  const end = () => {
    if (!over) settled();
    over = true;
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (!done) return controller.enqueue(value);
        controller.close();
      } catch (error) {
        controller.error(error);
      }
      end();
    },
    cancel(reason) {
      end();
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** Says so when the server answers under the policy's masking floor. It states that in a header: nothing is read from the content of an answer, which holds data of the source and of saved documents. */
export function noticingMaskFloor(transport: Fetcher, onMaskFloor: (() => void) | undefined): Fetcher {
  if (onMaskFloor === undefined) return transport;
  return async (input, init) => {
    const response = await transport(input, init);
    if (response.headers.get(MASK_FLOOR_HEADER) !== 'policy') return response;
    // told a task after the answer settles, so that whoever asked has it before what was read without the mask is dropped
    return followed(response, () => void setTimeout(onMaskFloor, 0));
  };
}
