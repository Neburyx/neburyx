import { z } from 'zod';
import { MAX_PATH_REFERENCE_LENGTH, MAX_STABLE_ID_LENGTH, pathSegmentOf } from './entities.js';
import { caseRefSchema, codePoints, MAX_CASE_REF_LENGTH } from './investigations.js';

/** A source ID as a mapping file may name one, so no source has an address outside it. */
export const LINK_SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** The longest address of a deep link that is read at all, more than the longest its parts can make. */
export const MAX_LINK_ADDRESS_LENGTH = 8192;
export const MAX_LINK_EXPIRES_LENGTH = 16;
export const MAX_LINK_SIGNATURE_LENGTH = 64;

export const linkSourceIdSchema = z.string().regex(LINK_SOURCE_ID);

/** A link that carries a signature or an expiry: what was signed, as the address holds it once decoded. */
export const signedLinkSchema = z
  .strictObject({
    sourceId: linkSourceIdSchema,
    entityType: z.string().min(1).refine((value) => codePoints(value) <= MAX_STABLE_ID_LENGTH).meta({ maxLength: MAX_STABLE_ID_LENGTH }),
    stableId: z.string().min(1).max(MAX_PATH_REFERENCE_LENGTH),
    caseRef: caseRefSchema.refine((value) => value !== '' && codePoints(value) <= MAX_CASE_REF_LENGTH).optional(),
    expires: z.string().max(MAX_LINK_EXPIRES_LENGTH).optional(),
    signature: z.string().max(MAX_LINK_SIGNATURE_LENGTH).optional(),
  })
  .refine((link) => link.expires !== undefined || link.signature !== undefined)
  // the generated schema does not carry the refinement, so it says the same itself
  .meta({ anyOf: [{ required: ['expires'] }, { required: ['signature'] }] });

/** `POST /v1/auth/links/verify`: empty for a link with no signature, so nothing of such a link is sent. */
export const linkCheckRequestSchema = z.union([z.strictObject({}), signedLinkSchema]);

export const LINK_OUTCOMES = ['accepted', 'expired', 'not-valid'] as const;
export const linkOutcomeSchema = z.enum(LINK_OUTCOMES);
export const linkCheckResponseSchema = z.strictObject({ outcome: linkOutcomeSchema });

export type SignedLink = z.infer<typeof signedLinkSchema>;

/** What the address of a deep link says; the expiry and signature are of a signed link. */
interface LinkAddressParts {
  readonly sourceId: string;
  readonly entityType: string;
  readonly stableId: string;
  readonly caseRef?: string;
  readonly expires?: string;
  readonly signature?: string;
}

/** The path and query of a deep link: each value percent-encoded once, a segment of the path as a path carries it. */
export function linkPathOf({ sourceId, entityType, stableId, caseRef, expires, signature }: LinkAddressParts): string {
  const pairs = Object.entries({ caseRef, expires, signature }).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`]));
  const segment = (value: string): string => encodeURIComponent(pathSegmentOf(value));
  return `/${sourceId}/entity/${segment(entityType)}/${segment(stableId)}${pairs.length === 0 ? '' : `?${pairs.join('&')}`}`;
}
export type LinkCheckRequest = z.infer<typeof linkCheckRequestSchema>;
export type LinkOutcome = z.infer<typeof linkOutcomeSchema>;
export type LinkCheckResponse = z.infer<typeof linkCheckResponseSchema>;

/** The `links` settings of the mapping file: the variable that holds the secret of signed links, and whether a link without a signature is refused (absent: it is not). */
export interface LinkSettings {
  readonly secretEnv: string;
  readonly requireSignature?: boolean;
}
