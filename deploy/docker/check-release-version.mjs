import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, zstdDecompressSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { REQUIRED_PLATFORMS } from './check-platforms.mjs';

/** The entry page of the web app in the image, and the folder it is in. */
export const ENTRY_PAGE = 'app/web/index.html';
const MARK_NAME = 'neburyx-release-version';
const BLOCK = 512;

/** The meta tag the web build writes into the entry page of a release (`apps/web/src/help/release-version.ts` holds the same name). */
export function releaseMark(version) {
  return `<meta name="${MARK_NAME}" content="${version}">`;
}

function decompressed(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return gunzipSync(bytes);
  if (bytes.length >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd) return zstdDecompressSync(bytes);
  return bytes;
}

function textOf(bytes, start, length) {
  const end = bytes.indexOf(0, start);
  return bytes.toString('utf8', start, end === -1 || end > start + length ? start + length : end);
}

function pathsOfPax(body) {
  const found = {};
  let offset = 0;
  while (offset < body.length) {
    const space = body.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number.parseInt(body.toString('utf8', offset, space), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = body.toString('utf8', space + 1, offset + length - 1);
    const equals = record.indexOf('=');
    if (equals !== -1) found[record.slice(0, equals)] = record.slice(equals + 1);
    offset += length;
  }
  return found;
}

const normal = (name) => name.replace(/^(?:\.\/)+/u, '').replace(/\/+$/u, '');

/** The entries of one tar layer: its path, type and, for a file, its content; PAX and GNU long names are read, and no other part of the archive is kept. */
export function* entriesOf(tar) {
  let offset = 0;
  let longName;
  let paxPath;
  while (offset + BLOCK <= tar.length) {
    if (tar.subarray(offset, offset + BLOCK).every((byte) => byte === 0)) return;
    const type = String.fromCharCode(tar[offset + 156] || 0x30);
    const size = Number.parseInt(textOf(tar, offset + 124, 12).trim() || '0', 8);
    const body = tar.subarray(offset + BLOCK, offset + BLOCK + size);
    const next = offset + BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === 'L') longName = textOf(body, 0, body.length);
    else if (type === 'x') paxPath = pathsOfPax(body)['path'];
    else if (type !== 'g') {
      const prefix = textOf(tar, offset + 345, 155);
      const own = textOf(tar, offset, 100);
      const name = normal(paxPath ?? longName ?? (prefix === '' ? own : `${prefix}/${own}`));
      longName = undefined;
      paxPath = undefined;
      yield { name, type, body };
    }
    offset = next;
  }
}

/** Whether a whiteout entry of a layer removes the entry page: the page itself, a folder above it, or everything a folder held before (the opaque marker). */
function removesEntryPage(name) {
  const slash = name.lastIndexOf('/');
  const folder = slash === -1 ? '' : name.slice(0, slash);
  const base = name.slice(slash + 1);
  if (base === '.wh..wh..opq') return ENTRY_PAGE.startsWith(`${folder}/`);
  if (!base.startsWith('.wh.')) return false;
  const removed = folder === '' ? base.slice(4) : `${folder}/${base.slice(4)}`;
  return ENTRY_PAGE === removed || ENTRY_PAGE.startsWith(`${removed}/`);
}

/** What a stack of layers leaves at the entry page: the page of the last layer that wrote it, unless a later layer removed it. A folder entry alone removes nothing. */
export function entryPageOf(layers) {
  let page;
  for (const layer of layers) {
    let own;
    for (const entry of entriesOf(layer)) {
      if (removesEntryPage(entry.name)) page = undefined;
      else if (entry.name === ENTRY_PAGE && entry.type === '0') own = entry.body;
    }
    if (own !== undefined) page = own;
  }
  return page;
}

/** The manifests of an index that name a platform, by `os/architecture`, following an index in an index. */
export function manifestsByPlatform(readJson, index) {
  const found = new Map();
  const visit = (descriptor) => {
    if (descriptor.platform) {
      const { os, architecture } = descriptor.platform;
      if (os !== 'unknown') found.set(`${os}/${architecture}`, descriptor);
      return;
    }
    if (typeof descriptor.mediaType === 'string' && descriptor.mediaType.includes('index')) {
      for (const child of readJson(descriptor.digest).manifests ?? []) visit(child);
    }
  };
  for (const descriptor of index.manifests ?? []) visit(descriptor);
  return found;
}

/**
 * The problems found checking that the entry page of the web app, as each required platform of the image leaves it, names `version`.
 * `folder` is the unpacked OCI archive (`index.json` and `blobs/`).
 */
export function releaseProblems(folder, version) {
  const blob = (digest) => readFileSync(join(folder, 'blobs', digest.replace(':', '/')));
  const readJson = (digest) => JSON.parse(blob(digest).toString('utf8'));
  const platforms = manifestsByPlatform(readJson, JSON.parse(readFileSync(join(folder, 'index.json'), 'utf8')));
  const problems = [];
  for (const platform of REQUIRED_PLATFORMS) {
    const descriptor = platforms.get(platform);
    if (descriptor === undefined) {
      problems.push(`${platform}: no image for the platform`);
      continue;
    }
    try {
      const layers = (readJson(descriptor.digest).layers ?? []).map((layer) => decompressed(blob(layer.digest)));
      const page = entryPageOf(layers);
      if (page === undefined) problems.push(`${platform}: the image has no ${ENTRY_PAGE}`);
      else if (!page.toString('utf8').includes(releaseMark(version))) problems.push(`${platform}: ${ENTRY_PAGE} does not name the release ${version}`);
    } catch (error) {
      problems.push(`${platform}: the image cannot be read (${error instanceof Error ? error.message : 'unknown error'})`);
    }
  }
  return problems;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [folder, version] = process.argv.slice(2);
  if (folder === undefined || version === undefined) {
    process.stderr.write('usage: node check-release-version.mjs <unpacked-oci-archive-folder> <major.minor.patch>\n');
    process.exit(2);
  }
  const problems = releaseProblems(folder, version);
  for (const problem of problems) process.stderr.write(`${problem}\n`);
  process.exit(problems.length === 0 ? 0 : 1);
}
