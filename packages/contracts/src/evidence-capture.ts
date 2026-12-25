import { z } from 'zod';
import { answerTagFields } from './answer-tags.js';
import { aggregateEdgeRefSchema, derivedEdgeRefSchema } from './edge-detail.js';
import { elementRefSchema, storedEdgeRefSchema, type StoredEdgeRef } from './graph.js';
import type { SummaryReading } from './summary.js';

/** One read the gate made for a capture, as a pack's query history holds it: the template by id, version and hash of its text, and the parameters after redaction. */
export interface CapturedRead {
  readonly templateId: string;
  readonly templateVersion: string;
  /** SHA-256 in hex of the template's statement text before any parameter is bound. */
  readonly templateSha256: string;
  readonly params: unknown;
  /** UTC, with milliseconds. */
  readonly completedAt: string;
  readonly partial: boolean;
}

/** What the evidence read reports for a stored edge of a capture: how many of its records can be shown, and the properties whose values cannot. The references themselves stay the edge's own. */
export interface CapturedEdgeEvidence {
  readonly ref: StoredEdgeRef;
  readonly readable: number;
  readonly unreadableProperties: readonly string[];
}

/** What a capture read: the elements the person may export, the reads that made them, when, and where they ran. A capture is not a snapshot: the bookmarks are causal lower bounds of its reads, one or more for each. */
export interface CapturedView {
  readonly reading: Pick<SummaryReading, 'nodes' | 'edges' | 'notRetrieved' | 'uncounted'>;
  /** How many distinct fields in the elements are masked. */
  readonly maskedFields: number;
  /** Whether the elements were read with masking on, which the request alone does not tell. */
  readonly masked: boolean;
  /** Whether a type is hidden from the person the elements were read for: their pack states no number of what it does not list. */
  readonly restricted?: boolean;
  /** The start of the first read and the end of the last, UTC with milliseconds. */
  readonly window: { readonly from: string; readonly to: string };
  /** The database the reads ran in: the one the adapter reported, or the source's configured one when it reported none. */
  readonly database: string;
  /** The server's own version text, `unknown` when no read gave one. */
  readonly serverVersion: string;
  /** The distinct bookmarks of the reads, in the order the reads returned. */
  readonly bookmarks: readonly string[];
  readonly reads: readonly CapturedRead[];
  /** The policy version and the identity of the source that every read of the capture was judged and run under; a capture whose reads ran under more than one is refused. */
  readonly policyVersion: string;
  readonly sourceIdentityHash: string;
  /** The evidence state of each stored edge the reads returned; absent when the reader does not report it, in which case a pack makes no claim about it. */
  readonly evidence?: readonly CapturedEdgeEvidence[];
}

/** The most bytes of PNG a capture takes for the picture of the view. */
export const MAX_VIEW_IMAGE_BYTES = 8_388_608;
/** The longest side of the picture in pixels, the same as the browser's own bound for a picture it draws. */
export const MAX_VIEW_IMAGE_EDGE = 8192;
/** The most pixels of the picture, the same as the browser's own bound for a picture it draws. */
export const MAX_VIEW_IMAGE_AREA = 16_777_216;

/** The most characters of base64 text the picture takes: four for each three bytes, rounded up. */
const MAX_VIEW_IMAGE_BASE64 = 4 * Math.ceil(MAX_VIEW_IMAGE_BYTES / 3);

/** `POST /v1/investigations/{id}/evidence-packs`: the references of the elements in view, never their content; the server reads them again through the gate. */
export const evidencePackCaptureRequestSchema = z.strictObject({
  mask: z.boolean().optional(),
  /** The picture of the view the browser drew, as the base64 text of a PNG; absent when it could not draw one. The schema only bounds the length of the text; the server checks that it is canonical base64 and the PNG. */
  viewImage: z.string().max(MAX_VIEW_IMAGE_BASE64).optional(),
  entities: z.array(elementRefSchema).default([]),
  edges: z.array(storedEdgeRefSchema).default([]),
  aggregates: z.array(aggregateEdgeRefSchema).default([]),
  derived: z.array(derivedEdgeRefSchema).default([]),
});

export type EvidencePackCaptureRequest = z.infer<typeof evidencePackCaptureRequestSchema>;

/** The URL of the route that captures a pack, with the investigation as its path parameter. */
export const EVIDENCE_PACK_CAPTURE_URL = '/v1/investigations/:id/evidence-packs';

/** The path of the capture route: the investigation. */
export const evidencePackCaptureParamsSchema = z.strictObject({ id: z.string().min(1) });

/** What a capture answers: the pack's id, its hash (the hash of its checksum list), its size and when it was made. */
export const evidencePackCreatedSchema = z.strictObject({
  ...answerTagFields,
  packId: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.number().int().nonnegative(),
  createdAtUtc: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
});

export type EvidencePackCreated = z.infer<typeof evidencePackCreatedSchema>;
