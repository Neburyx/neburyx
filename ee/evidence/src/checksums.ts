import { createHash } from 'node:crypto';
import type { ZipEntry } from './zip.js';

export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** `SHA256SUMS` in the `sha256sum` text format: `<64 hex>  <name>` and a newline, one line for each file in the order given. */
export function checksumsText(files: readonly ZipEntry[]): string {
  return files.map((file) => `${sha256Hex(file.bytes)}  ${file.name}\n`).join('');
}
