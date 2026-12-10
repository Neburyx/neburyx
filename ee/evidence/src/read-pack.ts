import { PACK_FILE_NAMES } from '@neburyx/contracts';
import { sha256Hex } from './checksums.js';
import { readZip, type ZipEntry } from './zip.js';

export interface ReadPack {
  readonly files: readonly ZipEntry[];
  /** `sha256` of the `SHA256SUMS` file, in hex; the pack hash. Absent when the zip has no `SHA256SUMS`. */
  readonly sha256: string | undefined;
}

/** The files of a pack zip in the zip's order, and its pack hash. It checks that the bytes are a zip whose entries match their headers; whether the pack is sound is the verifier's. */
export function readPack(bytes: Uint8Array): ReadPack {
  const files = readZip(bytes);
  const sums = files.find((file) => file.name === PACK_FILE_NAMES.checksums);
  return { files, sha256: sums === undefined ? undefined : sha256Hex(sums.bytes) };
}
