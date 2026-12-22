import { PACK_FILE_NAMES, PACK_FORMAT_VERSIONS, PACK_NOTICE, packElementLineSchema, packEvidenceLineSchema, packManifestSchema, packQueryLineSchema, type PackElementLine, type PackEvidenceLine, type PackManifest, type PackQueryLine } from '@neburyx/contracts';
import { canonicalJson } from './canonical-json.js';
import { checksumsText, sha256Hex } from './checksums.js';
import { SIGNATURE_LENGTH, type PackSigner } from './signer.js';
import { zipChunks, type ZipEntry } from './zip.js';

const NDJSON = 'application/x-ndjson';
const PNG = 'image/png';

/** What the caller states about the capture; the notice, the format version, the signing key id, the counts and the object list are the builder's, taken from the signer and the files. */
/** The policy of either format: the caller states the version, and its form decides the format the manifest is written in. */
type StatedPolicy = Omit<PackManifest['policy'], 'version'> & { readonly version: PackManifest['policy']['version'] };
export type PackManifestInput = Omit<PackManifest, 'notice' | 'formatVersion' | 'signingKeyId' | 'counts' | 'objects' | 'absent' | 'policy'> & { readonly policy: StatedPolicy } & Partial<Pick<PackManifest, 'formatVersion' | 'signingKeyId' | 'counts' | 'objects'>>;

export interface PackInput {
  readonly manifest: PackManifestInput;
  readonly elements: readonly PackElementLine[];
  readonly evidence: readonly PackEvidenceLine[];
  readonly queries: readonly PackQueryLine[];
  /** The bytes of the picture of the view, when the browser drew one. */
  readonly viewImage?: Uint8Array;
}

export interface BuiltPack {
  /** The zip, in order; a caller writes the chunks to a file without joining them. */
  readonly chunks: readonly Uint8Array[];
  /** `sha256(SHA256SUMS)`, in hex. It is kept outside the pack. */
  readonly sha256: string;
  /** The manifest as written. */
  readonly manifest: PackManifest;
}

/** A line that does not fit its schema: the message names the file and the line, never a value. */
export class PackBuildError extends Error {
  constructor(readonly file: string, readonly line: number | undefined, detail: string) {
    super(line === undefined ? `${file}: ${detail}` : `${file}, line ${line}: ${detail}`);
    this.name = 'PackBuildError';
  }
}

interface LineSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: readonly { path: readonly PropertyKey[] }[] } };
}

function linesOf<T>(file: string, schema: LineSchema<T>, lines: readonly unknown[]): Uint8Array {
  const parts = lines.map((line, index) => {
    const result = schema.safeParse(line);
    if (!result.success) throw new PackBuildError(file, index + 1, `does not fit the schema at ${result.error.issues[0]?.path.map(String).join('.') || '(line)'}`);
    return `${canonicalJson(result.data)}\n`;
  });
  return Buffer.from(parts.join(''), 'utf8');
}

const text = (value: unknown): Uint8Array => Buffer.from(`${canonicalJson(value)}\n`, 'utf8');

export async function buildPack(input: PackInput, signer: PackSigner): Promise<BuiltPack> {
  const elements = linesOf(PACK_FILE_NAMES.elements, packElementLineSchema, input.elements);
  const evidence = linesOf(PACK_FILE_NAMES.evidence, packEvidenceLineSchema, input.evidence);
  const queries = linesOf(PACK_FILE_NAMES.queries, packQueryLineSchema, input.queries);

  const objects = [
    { path: PACK_FILE_NAMES.elements, mediaType: NDJSON },
    { path: PACK_FILE_NAMES.evidence, mediaType: NDJSON },
    { path: PACK_FILE_NAMES.queries, mediaType: NDJSON },
    ...(input.viewImage === undefined ? [] : [{ path: PACK_FILE_NAMES.viewImage, mediaType: PNG }]),
  ];
  const { counts: _counts, objects: _objects, absent: _absent, formatVersion: _formatVersion, signingKeyId: _signingKeyId, ...stated }: Record<string, unknown> = input.manifest;
  const candidate = {
    ...stated,
    notice: PACK_NOTICE,
    // the form of the policy version decides the layout; a version of neither form fits none and is refused below
    formatVersion: typeof input.manifest.policy.version === 'string' ? PACK_FORMAT_VERSIONS[1] : PACK_FORMAT_VERSIONS[0],
    signingKeyId: signer.keyId,
    counts: {
      nodes: input.elements.filter((line) => line.kind === 'node').length,
      edges: input.elements.filter((line) => line.kind === 'edge').length,
      evidenceRefs: input.evidence.reduce((sum, line) => sum + line.evidenceRefs.length, 0),
    },
    objects,
    // what the pack lacks is derived from the files, so a pack cannot both hold the picture and call it absent
    ...(input.viewImage === undefined ? { absent: [{ path: PACK_FILE_NAMES.viewImage, reason: 'not-drawn' as const }] } : {}),
  };
  const parsed = packManifestSchema.safeParse(candidate);
  if (!parsed.success) throw new PackBuildError(PACK_FILE_NAMES.manifest, undefined, `does not fit the schema at ${parsed.error.issues[0]?.path.map(String).join('.') || '(manifest)'}`);
  const manifest = parsed.data;

  const files: ZipEntry[] = [
    { name: PACK_FILE_NAMES.manifest, bytes: text(manifest) },
    { name: PACK_FILE_NAMES.elements, bytes: elements },
    { name: PACK_FILE_NAMES.evidence, bytes: evidence },
    { name: PACK_FILE_NAMES.queries, bytes: queries },
    ...(input.viewImage === undefined ? [] : [{ name: PACK_FILE_NAMES.viewImage, bytes: input.viewImage }]),
  ];
  const sums: ZipEntry = { name: PACK_FILE_NAMES.checksums, bytes: Buffer.from(checksumsText(files), 'utf8') };
  const signature: unknown = await Promise.resolve().then(() => signer.sign(sums.bytes)).catch(() => undefined);
  if (signature === undefined) throw new PackBuildError(PACK_FILE_NAMES.signature, undefined, 'the signer could not sign');
  if (!(signature instanceof Uint8Array) || signature.byteLength !== SIGNATURE_LENGTH) throw new PackBuildError(PACK_FILE_NAMES.signature, undefined, `the signature is not ${SIGNATURE_LENGTH} bytes`);
  return { chunks: zipChunks([...files, sums, { name: PACK_FILE_NAMES.signature, bytes: signature }]), sha256: sha256Hex(sums.bytes), manifest };
}
