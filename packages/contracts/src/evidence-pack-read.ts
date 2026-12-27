import { z } from 'zod';
import { answerTagFields } from './answer-tags.js';
import { PACK_FORMAT_VERSIONS, type PackManifest } from './evidence-pack.js';
import { isSafePackId } from './evidence-store.js';
import { evidencePackDetailSchema } from './evidence-pack-detail.js';
import { countSchema } from './graph.js';

/** The route that answers what a stored pack is, and the route that hands out its file; both name the pack by its id alone. */
export const EVIDENCE_PACK_READ_URL = '/v1/evidence-packs/:id';
export const EVIDENCE_PACK_DOWNLOAD_URL = '/v1/evidence-packs/:id/download';

/** The path of both routes: a safe pack id (`status`, which names the availability route, is not one). */
export const evidencePackReadParamsSchema = z.strictObject({ id: z.string().refine(isSafePackId, { message: 'not a pack id' }) });
/** The one query of both routes: `mask=false` asks for a pack captured with values; `true`, or nothing, asks for no value. */
export const evidencePackReadQuerySchema = z.strictObject({ mask: z.enum(['true', 'false']).optional() });

const text = z.string().min(1);
const wholeCount = z.number().int().nonnegative();

/** What a person is told of a stored pack: the record, and the part of its verified manifest that describes the capture. Never who made it, the policy version, the read context, the bookmarks or the list of files. */
export const evidencePackSummarySchema = z.strictObject({
  ...answerTagFields,
  /** The only value: a pack that is stored, whole and readable by the caller. Every other state is an error answer. */
  status: z.literal('stored'),
  packId: text,
  investigationId: text,
  sourceId: text,
  createdAtUtc: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  sizeBytes: wholeCount,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** What the pack captured and what it does not hold, read from its own files. */
  detail: evidencePackDetailSchema,
  manifest: z.strictObject({
    formatVersion: z.literal(PACK_FORMAT_VERSIONS),
    signingKeyId: z.string().regex(/^[0-9a-f]{64}$/),
    capturedAtUtc: text,
    captureWindow: z.strictObject({ from: text, to: text }),
    counts: z.strictObject({ nodes: wholeCount, edges: wholeCount, evidenceRefs: wholeCount }),
    completeness: z.strictObject({
      partial: z.boolean(),
      unavailableEvidenceRefs: z.array(text),
      partialQueryLines: z.array(z.number().int().positive()).min(1).optional(),
      notRetrieved: countSchema.optional(),
    }),
    policy: z.strictObject({ redactionProfile: text }),
    retention: z.strictObject({ class: text, legalHold: z.boolean() }),
  }),
});

export type EvidencePackSummary = z.infer<typeof evidencePackSummarySchema>;

/** The part of a verified manifest that a summary shows, and nothing of it that names a person, a policy version or the read. */
export function summaryManifestOf(manifest: PackManifest): EvidencePackSummary['manifest'] {
  const { completeness } = manifest;
  return {
    formatVersion: manifest.formatVersion,
    signingKeyId: manifest.signingKeyId,
    capturedAtUtc: manifest.capturedAtUtc,
    captureWindow: { from: manifest.captureWindow.from, to: manifest.captureWindow.to },
    counts: { nodes: manifest.counts.nodes, edges: manifest.counts.edges, evidenceRefs: manifest.counts.evidenceRefs },
    completeness: {
      partial: completeness.partial,
      unavailableEvidenceRefs: [...completeness.unavailableEvidenceRefs],
      ...(completeness.partialQueryLines === undefined ? {} : { partialQueryLines: [...completeness.partialQueryLines] }),
      ...(completeness.notRetrieved === undefined ? {} : { notRetrieved: completeness.notRetrieved }),
    },
    policy: { redactionProfile: manifest.policy.redactionProfile },
    retention: { class: manifest.retention.class, legalHold: manifest.retention.legalHold },
  };
}

export const EVIDENCE_PACK_MEDIA_TYPE = 'application/zip';
export const evidencePackFilename = (packId: string): string => `evidence-pack-${packId}.zip`;

/** What the download route hands the mount to send as the file: the bytes, the attachment's name and the media type. */
export const evidencePackFileSchema = z.strictObject({
  bytes: z.instanceof(Uint8Array),
  filename: z.string().regex(/^evidence-pack-[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.zip$/),
  mediaType: z.literal(EVIDENCE_PACK_MEDIA_TYPE),
});

export type EvidencePackFile = z.infer<typeof evidencePackFileSchema>;
