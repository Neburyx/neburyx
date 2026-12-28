import { createHmac } from 'node:crypto';

interface SignedParts {
  readonly sourceId: string;
  readonly entityType: string;
  readonly stableId: string;
  readonly caseRef?: string;
  readonly expires: string;
}

/** The signature as another system would make it, from the documented text alone. */
export function signatureOf(parts: SignedParts, secret: Buffer): string {
  const text = [parts.sourceId, parts.entityType, parts.stableId, parts.caseRef ?? '', parts.expires].map((field) => `${Buffer.byteLength(field)}:${field}`).join('');
  return createHmac('sha256', secret).update(`neburyx-link-v1${text}`).digest('base64url');
}
