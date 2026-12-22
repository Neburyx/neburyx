import { z } from 'zod';
import { EVIDENCE_NOT_AVAILABLE, NO_STABLE_ID } from './edge-detail.js';
import { countSchema, edgeRefSchema, edgeSchema, nodeSchema } from './graph.js';
import { sourcePolicyVersionSchema } from './policy.js';

/** The versions of the pack layout; every manifest carries one as `formatVersion`. 1 states the policy version as a whole number, 2 as the text of the version of the person's decision on the source. */
export const PACK_FORMAT_VERSIONS = [1, 2] as const;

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

const manifestShape = {
  notice: z.literal(PACK_NOTICE),
  /** The SHA-256, in hex, of the DER encoding of the public key that signed `SHA256SUMS`. */
  signingKeyId: sha256Hex,
  packId: text,
  investigationId: text,
  sourceId: text,
  capturedAtUtc: text,
  captureWindow: z.strictObject({ from: text, to: text }),
  sourceReadContext: z.strictObject({ database: text, serverVersion: text, bookmarks: z.array(text) }),
  counts: z.strictObject({ nodes: count, edges: count, evidenceRefs: count }),
  completeness: z.strictObject({
    partial: z.boolean(),
    unavailableEvidenceRefs: z.array(text),
    /** The 1-based lines of `queries.jsonl` whose read was cut short; absent when none was. */
    partialQueryLines: z.array(z.number().int().positive()).min(1).optional(),
    /** The shown reader's count of what it could not retrieve (from previews it already held), as the capture had it, with its quality and scope; absent in a pack made before the capture recorded it. */
    notRetrieved: countSchema.optional(),
  }),
  objects: z.array(z.strictObject({ path: text, mediaType: text })),
  /** What the pack lacks by design and says so: the picture of the view when the browser could not draw one. Absent when the pack lacks nothing it names. */
  absent: z.array(z.strictObject({ path: z.literal(PACK_FILE_NAMES.viewImage), reason: z.literal('not-drawn') })).length(1).optional(),
  retention: z.strictObject({ class: text, legalHold: z.boolean() }),
  generator: z.strictObject({ neburyxVersion: text }),
};

const policyOf = <Version extends z.ZodType>(version: Version) => z.strictObject({ version, principalRef: text, redactionProfile: text });

export const packManifestSchema = z.discriminatedUnion('formatVersion', [
  z.strictObject({ ...manifestShape, formatVersion: z.literal(PACK_FORMAT_VERSIONS[0]), policy: policyOf(count) }),
  z.strictObject({ ...manifestShape, formatVersion: z.literal(PACK_FORMAT_VERSIONS[1]), policy: policyOf(sourcePolicyVersionSchema) }),
]);

/** A line of `elements.jsonl`: a node or an edge as the gate returned it, after redaction. */
export const packElementLineSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('node'), element: nodeSchema }),
  z.strictObject({ kind: z.literal('edge'), element: edgeSchema }),
]);

/** Why an edge's line has no evidence to show: the state the evidence read reports for it (no record for a stored edge, no stable ID for an aggregate edge). */
const packEvidenceUnavailableCodeSchema = z.enum([EVIDENCE_NOT_AVAILABLE, NO_STABLE_ID]);

/** A line of `evidence.jsonl`: the evidence references of one edge and, for a derived edge, what supports it. An aggregate edge lists none by its nature and says so with the code. */
export const packEvidenceLineSchema = z.strictObject({
  edgeRef: edgeRefSchema,
  evidenceRefs: z.array(z.string()),
  unavailable: z.strictObject({ code: packEvidenceUnavailableCodeSchema }).optional(),
  /** The properties of the mapping whose evidence values the evidence read could not show, for a stored edge that has any. */
  unreadableProperties: z.array(text).min(1).optional(),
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
