import type { Fetcher } from './client.js';

/** The marker of a property the policy masked, as it stands in the text of an answer: a quick look before the answer is read as JSON. */
const POLICY_MARK = '"maskedBy":"policy"';

/** Whether a property of an answer is marked by the policy. What a property's value holds is data of the source, never a mark of the answer's own. */
function holdsPolicyMark(part: unknown): boolean {
  if (Array.isArray(part)) return part.some(holdsPolicyMark);
  if (typeof part !== 'object' || part === null) return false;
  if ('dataClass' in part) return 'maskedBy' in part && part.maskedBy === 'policy';
  return Object.values(part).some(holdsPolicyMark);
}

/** Says so when an answer carries a property the policy masked, wherever the answer goes on to be shown. A streamed answer is left to whoever reads the stream. */
export function noticingPolicyMarks(transport: Fetcher, onMarked: (() => void) | undefined): Fetcher {
  if (onMarked === undefined) return transport;
  return async (input, init) => {
    const response = await transport(input, init);
    if (response.ok && (response.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
      // read apart from the caller's own read of the body; a body that cannot be read is the caller's failure to report
      void response
        .clone()
        .text()
        .then((text) => {
          if (text.includes(POLICY_MARK) && holdsPolicyMark(JSON.parse(text))) onMarked();
        })
        .catch(() => undefined);
    }
    return response;
  };
}
