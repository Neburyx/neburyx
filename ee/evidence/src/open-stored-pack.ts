import { PACK_FILE_NAMES, packManifestSchema, type EvidencePackRecord, type EvidencePackStore, type PackManifest, EvidencePackError } from '@neburyx/contracts';
import { SIGNATURE_LENGTH, type PackSigner } from './signer.js';
import { verifyPack } from './verify-pack.js';
import { readZip } from './zip.js';

/** A stored pack that passed every check, with its bytes. */
export interface StoredPack {
  readonly record: EvidencePackRecord;
  readonly manifest: PackManifest;
  readonly bytes: Uint8Array;
}

const damaged = (): EvidencePackError => new EvidencePackError('integrity');

/**
 * Reads a stored pack and checks it against what was stored, before any caller may be handed a byte: the store checks the size, the pack hash and the hash of the whole file against the record, and this checks the pack
 * itself (its entries, its checksums, its manifest and its signature) and that its manifest names the pack, the investigation and the source of the record. Resolves undefined when the record is gone; rejects with
 * `EvidencePackError` `integrity` for every kind of damage, a missing file and every change of the stored zip included, and says nothing of which it was.
 *
 * A pack signed by a key the server no longer holds is judged without that signature (the whole-file hash and the checksums stand for it), so a key rotation never makes an old pack look damaged; the signature must still be
 * there, whole in length.
 */
export async function openStoredPack(store: Pick<EvidencePackStore, 'read'>, signer: PackSigner, packId: string): Promise<StoredPack | undefined> {
  const stored = await store.read(packId);
  if (stored === undefined) return undefined;
  const { record, bytes } = stored;
  let result;
  let manifest: PackManifest;
  let signatureLength: number | undefined;
  try {
    result = verifyPack(bytes, signer.publicKeyPem);
    const entries = readZip(bytes);
    const manifestBytes = entries.find((entry) => entry.name === PACK_FILE_NAMES.manifest)?.bytes;
    if (manifestBytes === undefined) throw damaged();
    manifest = packManifestSchema.parse(JSON.parse(Buffer.from(manifestBytes).toString('utf8')));
    signatureLength = entries.find((entry) => entry.name === PACK_FILE_NAMES.signature)?.bytes.byteLength;
  } catch {
    throw damaged();
  }
  const rotated = manifest.signingKeyId !== signer.keyId;
  const findings = result.ok ? [] : result.findings.filter((finding) => !(rotated && finding.code === 'wrong-key'));
  if (findings.length > 0 || signatureLength !== SIGNATURE_LENGTH) throw damaged();
  if (manifest.packId !== record.packId || manifest.investigationId !== record.investigationId || manifest.sourceId !== record.sourceId) throw damaged();
  // a manifest that states a decision states the record's: what is served is judged by the record, and read by the manifest
  if (typeof manifest.policy.version === 'string' && manifest.policy.version !== record.policyVersion) throw damaged();
  return { record, manifest, bytes };
}
