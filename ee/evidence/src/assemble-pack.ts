import type { CapturedView, PackManifest, PackQueryLine } from '@neburyx/contracts';
import { buildPack, PackBuildError, type BuiltPack } from './build-pack.js';
import type { PackSigner } from './signer.js';

/** What a capture is turned into a pack with: who and what it is for, and how the person was judged. */
export interface PackAssemblyInput {
  readonly packId: string;
  readonly investigationId: string;
  readonly sourceId: string;
  /** UTC, with milliseconds: when the pack is made. */
  readonly capturedAtUtc: string;
  readonly view: CapturedView;
  /** The application's policy version for the source: a whole number as text, or `none` where there is no policy. */
  readonly policyVersion: string;
  /** The keyed reference of the person; never the internal identifier. */
  readonly principalRef: string;
  readonly masked: boolean;
  readonly generatorVersion: string;
}

/** The redaction profile a pack records, from whether the capture was masked. */
export const REDACTION_PROFILE = { plain: 'investigator', masked: 'investigator-masked' } as const;

const WHOLE_NUMBER = /^(?:0|[1-9][0-9]*)$/;

/** The policy version as the manifest holds it: the application's when it is a whole number, `0` otherwise (`none`). */
export const policyVersionNumber = (version: string): number => (WHOLE_NUMBER.test(version) ? Number(version) : 0);

function queryLineOf(read: CapturedView['reads'][number], index: number): PackQueryLine {
  if (!WHOLE_NUMBER.test(read.templateVersion)) throw new PackBuildError('queries.jsonl', index + 1, 'the template version is not a whole number');
  if (typeof read.params !== 'object' || read.params === null || Array.isArray(read.params)) throw new PackBuildError('queries.jsonl', index + 1, 'the parameters are not an object');
  return {
    templateId: read.templateId,
    templateVersion: Number(read.templateVersion),
    templateSha256: read.templateSha256,
    params: { ...read.params },
    completedAt: read.completedAt,
    partial: read.partial,
  };
}

/**
 * Builds and signs the pack of a capture. Its elements are the nodes and edges the person may export, after redaction; its queries are the reads that made them; its manifest says when and where they ran,
 * how the person was judged and that the retention is the customer's own. The record of evidence is written by a later feature: `evidence.jsonl` is empty and the completeness says only whether a read was partial.
 */
export async function assemblePack(input: PackAssemblyInput, signer: PackSigner): Promise<BuiltPack> {
  const { view } = input;
  const manifest: Omit<PackManifest, 'notice' | 'formatVersion' | 'signingKeyId' | 'counts' | 'objects'> = {
    packId: input.packId,
    investigationId: input.investigationId,
    sourceId: input.sourceId,
    capturedAtUtc: input.capturedAtUtc,
    captureWindow: { from: view.window.from, to: view.window.to },
    sourceReadContext: { database: view.database, serverVersion: view.serverVersion, bookmarks: [...view.bookmarks] },
    policy: { version: policyVersionNumber(input.policyVersion), principalRef: input.principalRef, redactionProfile: input.masked ? REDACTION_PROFILE.masked : REDACTION_PROFILE.plain },
    completeness: { partial: view.reads.some((read) => read.partial), unavailableEvidenceRefs: [] },
    retention: { class: 'customer-default', legalHold: false },
    generator: { neburyxVersion: input.generatorVersion },
  };
  return buildPack(
    {
      manifest,
      elements: [...view.reading.nodes.map((element) => ({ kind: 'node' as const, element })), ...view.reading.edges.map((element) => ({ kind: 'edge' as const, element }))],
      evidence: [],
      queries: view.reads.map(queryLineOf),
    },
    signer,
  );
}
