import { gunzipSync } from 'node:zlib';

const BLOCK = 512;

const text = (buffer, start, length) => {
  const slice = buffer.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
};

/** The regular files of a gzip tarball by path, or undefined when the bytes are not a tarball this reader understands. */
export function readTarballFiles(bytes) {
  let tar;
  try {
    tar = gunzipSync(bytes);
  } catch {
    return undefined;
  }
  const files = new Map();
  let position = 0;
  let longPath;
  while (position + BLOCK <= tar.length) {
    const header = tar.subarray(position, position + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const size = Number.parseInt(text(header, 124, 12).trim() || '0', 8);
    if (!Number.isInteger(size)) return undefined;
    const type = text(header, 156, 1);
    const data = tar.subarray(position + BLOCK, position + BLOCK + size);
    position += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === 'x') {
      const match = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'));
      longPath = match?.[1];
      continue;
    }
    if (type === 'L') {
      longPath = text(data, 0, data.length);
      continue;
    }
    const prefix = text(header, 345, 155);
    const name = longPath ?? (prefix === '' ? text(header, 0, 100) : `${prefix}/${text(header, 0, 100)}`);
    longPath = undefined;
    if (type === '0' || type === '') files.set(name, data);
  }
  return files;
}

/** The manifest of a package tarball, or undefined when it has none or it is not JSON. */
export function readManifest(files) {
  const bytes = files?.get('package/package.json');
  if (bytes === undefined) return undefined;
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return undefined;
  }
}
