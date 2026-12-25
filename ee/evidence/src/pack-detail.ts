import { EvidencePackError, PACK_FILE_NAMES, packElementLineSchema, packEvidenceLineSchema, packQueryLineSchema, type EvidencePackDetail, type PackManifest, type StoredElements } from '@neburyx/contracts';
import { readZip } from './zip.js';

const damaged = (): EvidencePackError => new EvidencePackError('integrity');

/** The lines of a file of the pack, each checked by `parse`; a line the reader does not recognise makes the whole pack unreadable and echoes nothing of it. */
function linesOf<T>(file: Uint8Array | undefined, parse: (value: unknown) => T): T[] {
  if (file === undefined) throw damaged();
  const text = Buffer.from(file).toString('utf8');
  if (text === '') return [];
  const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n');
  try {
    return lines.map((line) => parse(JSON.parse(line)));
  } catch {
    throw damaged();
  }
}

/** Everything a stored pack names, as references, and whether it states as a number a count of elements it does not list. Rejects as `packDetailOf` does. */
export function packHeldOf(bytes: Uint8Array, manifest: PackManifest): { readonly elements: StoredElements; readonly statesUnlistedCount: boolean } {
  const entries = readZip(bytes);
  const file = (name: string): Uint8Array | undefined => entries.find((entry) => entry.name === name)?.bytes;
  const elements = linesOf(file(PACK_FILE_NAMES.elements), (value) => packElementLineSchema.parse(value));
  const evidence = linesOf(file(PACK_FILE_NAMES.evidence), (value) => packEvidenceLineSchema.parse(value));
  const edges = elements.flatMap((line) => (line.kind === 'edge' ? [line.element] : []));
  // the picture of a view with an aggregate draws its member count, which nothing can take out of it
  const picturesCount = file(PACK_FILE_NAMES.viewImage) !== undefined && edges.some((edge) => 'aggregate' in edge.ref);
  return {
    elements: {
      entities: [...elements.flatMap((line) => (line.kind === 'node' ? [line.element.ref] : [])), ...edges.flatMap((edge) => [edge.from, edge.to])],
      relationships: [...edges.map((edge) => edge.ref), ...evidence.flatMap((line) => [line.edgeRef, ...(line.derivation?.supportingEdgeRefs ?? [])])],
    },
    statesUnlistedCount: picturesCount || manifest.completeness.notRetrieved?.value !== undefined || edges.some((edge) => edge.memberCount?.value !== undefined),
  };
}

/**
 * What a stored pack captured and what it does not hold, from its own files: the one read of the file that the summary makes (the bytes are already whole and proved). Only the reasons the pack records are named: the count of what was not retrieved, the reads cut short, the edges whose evidence is not available, and a view image that is not in the file .
 * An aggregate relationship lists no evidence by its nature and is never an absent item. Rejects with `EvidencePackError` `integrity` for a file or a line it does not recognise.
 */
export function packDetailOf(bytes: Uint8Array, manifest: PackManifest): EvidencePackDetail {
  const entries = readZip(bytes);
  const file = (name: string): Uint8Array | undefined => entries.find((entry) => entry.name === name)?.bytes;
  const elements = linesOf(file(PACK_FILE_NAMES.elements), (value) => packElementLineSchema.parse(value));
  const evidence = linesOf(file(PACK_FILE_NAMES.evidence), (value) => packEvidenceLineSchema.parse(value));
  const queries = linesOf(file(PACK_FILE_NAMES.queries), (value) => packQueryLineSchema.parse(value));

  let entities = 0;
  let relationships = 0;
  let aggregates = 0;
  let masked = 0;
  for (const line of elements) {
    if (line.kind === 'node') entities += 1;
    else if ('aggregate' in line.element.ref) aggregates += 1;
    else relationships += 1;
    masked += line.element.properties.filter((property) => property.masked).length;
  }
  const notShown = new Set<string>();
  for (const line of evidence) for (const property of line.unreadableProperties ?? []) notShown.add(property);
  const hasImage = file(PACK_FILE_NAMES.viewImage) !== undefined;
  const { completeness } = manifest;

  const absent: EvidencePackDetail['absent'] = [];
  // a capture that lost nothing records an exact zero: that is not an absent item
  const lost = completeness.notRetrieved;
  if (lost !== undefined && (lost.quality !== 'exact' || (lost.value ?? 1) > 0)) absent.push({ kind: 'not-retrieved', count: lost });
  if (completeness.partialQueryLines !== undefined) absent.push({ kind: 'partial-read', count: { value: completeness.partialQueryLines.length, quality: 'exact', scope: 'pack-queries' } });
  if (completeness.unavailableEvidenceRefs.length > 0) absent.push({ kind: 'evidence-unavailable', count: { value: completeness.unavailableEvidenceRefs.length, quality: 'exact', scope: 'pack-evidence' } });
  if (!hasImage) absent.push({ kind: 'view-image', count: { value: 1, quality: 'exact', scope: 'pack-files' } });

  return {
    captured: {
      entities,
      relationships,
      aggregateRelationships: aggregates,
      evidenceRecords: manifest.counts.evidenceRefs,
      queries: { value: queries.length, quality: 'exact', scope: 'pack-queries' },
      maskedFields: masked,
      viewImage: hasImage ? 'included' : 'absent',
    },
    evidenceValuesNotShown: [...notShown].sort(),
    serverVersion: manifest.sourceReadContext.serverVersion,
    absent,
  };
}
