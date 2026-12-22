import { COMMUNITY_POLICY_VERSION, edgeRefSegmentOf, EVIDENCE_NOT_AVAILABLE, NO_STABLE_ID, sourcePolicyVersionSchema, type CapturedEdgeEvidence, type CapturedView, type PackEvidenceLine, type PackQueryLine } from '@neburyx/contracts';
import { buildPack, PackBuildError, type BuiltPack, type PackManifestInput } from './build-pack.js';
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
  /** The bytes of the picture of the view, already checked; absent when the browser drew none, which the manifest then says. */
  readonly viewImage?: Uint8Array;
}

/** The redaction profile a pack records, from whether the capture was masked. */
export const REDACTION_PROFILE = { plain: 'investigator', masked: 'investigator-masked' } as const;

const WHOLE_NUMBER = /^(?:0|[1-9][0-9]*)$/;

/** The policy version as the manifest holds it: the text of a signed-in person's decision on the source, `0` for `none`, or the application's whole number. Any other text is no decision, and no pack is made of it. */
export function statedPolicyVersion(version: string): number | string {
  if (sourcePolicyVersionSchema.safeParse(version).success) return version;
  if (version === COMMUNITY_POLICY_VERSION) return 0;
  if (WHOLE_NUMBER.test(version)) return Number(version);
  throw new PackBuildError('manifest.json', undefined, 'the policy version is not one a decision on a source gives');
}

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

const stateKey = (ref: unknown): string => edgeRefSegmentOf(ref as Parameters<typeof edgeRefSegmentOf>[0]);

/** The line of an edge, and whether its evidence is absent: an aggregate edge lists none by nature and says so; a stored edge the evidence read reported no record for is absent; one with records that cannot be shown names those properties and is not absent. */
function evidenceLineOf(edge: CapturedView['reading']['edges'][number], index: number, states: ReadonlyMap<string, CapturedEdgeEvidence>, reported: boolean): { readonly line: PackEvidenceLine; readonly absent: boolean } {
  const state = 'stableId' in edge.ref ? states.get(stateKey(edge.ref)) : undefined;
  if ('stableId' in edge.ref && state === undefined && reported) throw new PackBuildError('evidence.jsonl', index + 1, 'no evidence state for a stored edge');
  const absent = state !== undefined && state.readable === 0 && state.unreadableProperties.length === 0;
  const code = 'aggregate' in edge.ref ? NO_STABLE_ID : absent ? EVIDENCE_NOT_AVAILABLE : undefined;
  return {
    line: {
      edgeRef: edge.ref,
      evidenceRefs: [...edge.evidenceRefs],
      ...(code === undefined ? {} : { unavailable: { code } }),
      ...(state === undefined || state.unreadableProperties.length === 0 ? {} : { unreadableProperties: [...state.unreadableProperties] }),
      ...(edge.derivation === undefined ? {} : { derivation: { ruleId: edge.derivation.ruleId, ruleVersion: edge.derivation.ruleVersion, supportingEdgeRefs: [...edge.derivation.supportingEdgeRefs] } }),
    },
    absent,
  };
}

/**
 * Builds and signs the pack of a capture. Its elements are the nodes and edges the person may export, after redaction; its queries are the reads that made them; its manifest says when and where they ran,
 * how the person was judged and that the retention is the customer's own. `evidence.jsonl` has one line for each edge, in the order of the elements, with the edge's reference and its evidence references as the gate returned them.
 */
export async function assemblePack(input: PackAssemblyInput, signer: PackSigner): Promise<BuiltPack> {
  const { view } = input;
  const states = new Map((view.evidence ?? []).map((state) => [stateKey(state.ref), state] as const));
  const lines = view.reading.edges.map((edge, index) => evidenceLineOf(edge, index, states, view.evidence !== undefined));
  const partialLines = view.reads.flatMap((read, index) => (read.partial ? [index + 1] : []));
  const manifest: PackManifestInput = {
    packId: input.packId,
    investigationId: input.investigationId,
    sourceId: input.sourceId,
    capturedAtUtc: input.capturedAtUtc,
    captureWindow: { from: view.window.from, to: view.window.to },
    sourceReadContext: { database: view.database, serverVersion: view.serverVersion, bookmarks: [...view.bookmarks] },
    policy: { version: statedPolicyVersion(input.policyVersion), principalRef: input.principalRef, redactionProfile: input.masked ? REDACTION_PROFILE.masked : REDACTION_PROFILE.plain },
    completeness: {
      partial: view.reads.some((read) => read.partial),
      unavailableEvidenceRefs: lines.filter((entry) => entry.absent).map((entry) => edgeRefSegmentOf(entry.line.edgeRef)),
      ...(partialLines.length === 0 ? {} : { partialQueryLines: partialLines }),
      notRetrieved: { ...view.reading.notRetrieved },
    },
    retention: { class: 'customer-default', legalHold: false },
    generator: { neburyxVersion: input.generatorVersion },
  };
  return buildPack(
    {
      manifest,
      elements: [...view.reading.nodes.map((element) => ({ kind: 'node' as const, element })), ...view.reading.edges.map((element) => ({ kind: 'edge' as const, element }))],
      evidence: lines.map((entry) => entry.line),
      queries: view.reads.map(queryLineOf),
      ...(input.viewImage === undefined ? {} : { viewImage: input.viewImage }),
    },
    signer,
  );
}
