import type { Fetcher } from './client.js';
import { sourceRead, type RequestSource } from './reveal-requests.js';

const codeOf = async (response: Response): Promise<unknown> => {
  try {
    return ((await response.clone().json()) as { readonly error?: { readonly code?: unknown } }).error?.code;
  } catch {
    return undefined;
  }
};

/** Says so, with what the request reads where it tells, when a request is answered that its source is unavailable; before whoever asked has the answer. */
export function noticingUnavailable(transport: Fetcher, onUnavailable: ((source: RequestSource | undefined) => void) | undefined): Fetcher {
  if (onUnavailable === undefined) return transport;
  return async (input, init) => {
    const response = await transport(input, init);
    if (response.status === 503 && (await codeOf(response)) === 'SOURCE_UNAVAILABLE') onUnavailable(sourceRead(input, init));
    return response;
  };
}
