export { checkDuplicateRefused, checkNoRemovalMember, runStoreConformance } from './conformance.js';
export type { StoreConformanceFactory } from './conformance.js';
export { createStubEvidencePackStore } from './stub-store.js';
export { buildSigned, input as packInput, node as packNode, testPublicKeyPem, testSigner } from './pack-fixtures.js';
import { buildSigned, input } from './pack-fixtures.js';

/** A small signed pack, for the tests of a store: its bytes and its pack hash. */
export async function createSamplePack(): Promise<{ readonly bytes: Uint8Array; readonly sha256: string }> {
  const built = await buildSigned(input());
  return { bytes: Buffer.concat(built.chunks), sha256: built.sha256 };
}
