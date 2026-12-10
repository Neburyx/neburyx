import { z } from 'zod';
import { edgeRefSchema, edgeSchema, nodeSchema } from './graph.js';

/** The version of the pack layout; every manifest carries it as `formatVersion`. */
export const PACK_FORMAT_VERSION = 1;

export const PACK_FILE_NAMES = {
  manifest: 'manifest.json',
  elements: 'elements.jsonl',
  evidence: 'evidence.jsonl',
  queries: 'queries.jsonl',
  viewImage: 'view.png',
  checksums: 'SHA256SUMS',
  signature: 'SHA256SUMS.sig',
} as const;

/** What every manifest says about itself: a pack is a record of a capture, not an archive that stands as evidence. */
export const PACK_NOTICE = 'Not a legal archive. Immutability does not make a pack legal evidence. Chain of custody and retention follow customer policy.';

const text = z.string().min(1);
const count = z.number().int().nonnegative();
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

export const packManifestSchema = z.strictObject({
  notice: z.literal(PACK_NOTICE),
  formatVersion: z.literal(PACK_FORMAT_VERSION),
  /** The SHA-256, in hex, of the DER encoding of the public key that signed `SHA256SUMS`. */
  signingKeyId: sha256Hex,
  packId: text,
  investigationId: text,
  sourceId: text,
  capturedAtUtc: text,
  captureWindow: z.strictObject({ from: text, to: text }),
  sourceReadContext: z.strictObject({ database: text, serverVersion: text, bookmarks: z.array(text) }),
  policy: z.strictObject({ version: count, principalRef: text, redactionProfile: text }),
  counts: z.strictObject({ nodes: count, edges: count, evidenceRefs: count }),
  completeness: z.strictObject({ partial: z.boolean(), unavailableEvidenceRefs: z.array(text) }),
  objects: z.array(z.strictObject({ path: text, mediaType: text })),
  retention: z.strictObject({ class: text, legalHold: z.boolean() }),
  generator: z.strictObject({ neburyxVersion: text }),
});

/** A line of `elements.jsonl`: a node or an edge as the gate returned it, after redaction. */
export const packElementLineSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('node'), element: nodeSchema }),
  z.strictObject({ kind: z.literal('edge'), element: edgeSchema }),
]);

/** A line of `evidence.jsonl`: the evidence references of one edge and, for a derived edge, what supports it. */
export const packEvidenceLineSchema = z.strictObject({
  edgeRef: edgeRefSchema,
  evidenceRefs: z.array(z.string()),
  derivation: z.strictObject({ ruleId: text, ruleVersion: count, supportingEdgeRefs: z.array(edgeRefSchema) }).optional(),
});

/** A line of `queries.jsonl`: one read the capture made, by template, with the parameters as they were redacted. */
export const packQueryLineSchema = z.strictObject({
  templateId: text,
  templateVersion: count,
  templateSha256: sha256Hex,
  params: z.record(z.string(), z.unknown()),
  completedAt: text,
  partial: z.boolean(),
});

export type PackManifest = z.infer<typeof packManifestSchema>;
export type PackElementLine = z.infer<typeof packElementLineSchema>;
export type PackEvidenceLine = z.infer<typeof packEvidenceLineSchema>;
export type PackQueryLine = z.infer<typeof packQueryLineSchema>;
