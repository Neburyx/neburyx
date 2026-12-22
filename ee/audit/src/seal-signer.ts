import { loadSigningKey } from '@neburyx/ee-evidence';

export type SealSigning =
  | { readonly state: 'unconfigured' }
  | { readonly state: 'ready'; readonly keyId: string; readonly publicKeyPem: string; readonly sign: (sealHash: Buffer) => Promise<Uint8Array> }
  | { readonly state: 'refused'; readonly problems: readonly string[] };

/** The key that signs the seals is the key that signs evidence packs, read from the same file the same way; a sentence about a refused file never holds any of its text. */
export async function loadSealSigning(env: Readonly<Record<string, string | undefined>>): Promise<SealSigning> {
  const key = await loadSigningKey(env);
  if (key.state === 'ready') {
    return { state: 'ready', keyId: key.signer.keyId, publicKeyPem: key.signer.publicKeyPem, sign: (sealHash) => key.signer.sign(sealHash) };
  }
  return key;
}
