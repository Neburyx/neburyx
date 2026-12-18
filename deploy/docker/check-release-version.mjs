import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { gunzipSync, zstdDecompressSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { parse } from 'parse5';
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

function octal(bytes, start, length, what) {
  const text = textOf(bytes, start, length).trim();
  if (!/^[0-7]+$/u.test(text)) throw new Error(`${what} is not a number`);
  return Number.parseInt(text, 8);
}

function checksumOk(header) {
  let sum = 0;
  for (let index = 0; index < BLOCK; index += 1) sum += index >= 148 && index < 156 ? 0x20 : header[index];
  return sum === octal(header, 148, 8, 'a header checksum');
}

/** The records of a PAX header (`<length> <key>=<value>\n`, each exactly as long as it says); anything else throws. */
function pathsOfPax(body) {
  const found = {};
  let offset = 0;
  while (offset < body.length) {
    const space = body.indexOf(0x20, offset);
    const length = space === -1 ? Number.NaN : Number(body.toString('utf8', offset, space));
    if (!Number.isInteger(length) || length <= space - offset + 1 || offset + length > body.length || body[offset + length - 1] !== 0x0a) throw new Error('a layer holds a malformed PAX record');
    const record = body.toString('utf8', space + 1, offset + length - 1);
    const equals = record.indexOf('=');
    if (equals < 1) throw new Error('a layer holds a malformed PAX record');
    found[record.slice(0, equals)] = record.slice(equals + 1);
    offset += length;
  }
  if (found['size'] !== undefined) throw new Error('a layer holds a PAX size, which the check does not read');
  return found;
}

/** The path as a lookup finds it: `a/./b`, `a//b` and a leading `./` are the same path as `a/b`. */
const normal = (name) => posix.normalize(name).replace(/^\/+/u, '').replace(/\/+$/u, '');

/** The entries of one tar layer: its path, type and, for a file, its content; PAX and GNU long names are read. A layer that is not a tar, or is cut short, throws. */
export function* entriesOf(tar) {
  let offset = 0;
  let longName;
  let paxPath;
  if (tar.length === 0) throw new Error('a layer is empty');
  while (offset < tar.length) {
    if (offset + BLOCK > tar.length) throw new Error('a layer ends inside a header');
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) return;
    if (!checksumOk(header)) throw new Error('a layer holds a header with a wrong checksum');
    const type = String.fromCharCode(header[156] || 0x30);
    const size = octal(header, 124, 12, 'an entry size');
    if (offset + BLOCK + size > tar.length) throw new Error('a layer ends inside an entry');
    const body = tar.subarray(offset + BLOCK, offset + BLOCK + size);
    if (type === 'L') longName = textOf(body, 0, body.length);
    else if (type === 'x') paxPath = pathsOfPax(body)['path'];
    else if (type !== 'g') {
      const prefix = textOf(header, 345, 155);
      const own = textOf(header, 0, 100);
      const name = normal(paxPath ?? longName ?? (prefix === '' ? own : `${prefix}/${own}`));
      longName = undefined;
      paxPath = undefined;
      yield { name, type, body };
    }
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  throw new Error('a layer has no end marker');
}

const ANCESTORS = ['app', 'app/web'];

/** Whether a whiteout entry of a layer removes what lower layers held at the entry page: the page itself, a folder above it, or everything a folder held (the opaque marker, at the root too). */
function removesEntryPage(name) {
  const slash = name.lastIndexOf('/');
  const folder = slash === -1 ? '' : name.slice(0, slash);
  const base = name.slice(slash + 1);
  if (base === '.wh..wh..opq') return folder === '' || ENTRY_PAGE.startsWith(`${folder}/`);
  if (!base.startsWith('.wh.')) return false;
  const removed = folder === '' ? base.slice(4) : `${folder}/${base.slice(4)}`;
  return ENTRY_PAGE === removed || ENTRY_PAGE.startsWith(`${removed}/`);
}

/**
 * What a stack of layers leaves at the entry page: the page of the last layer that wrote it as a file, unless a later layer removed it or put something else in its place (a link, a folder, or a file or link where one of its folders was).
 * An entry that only lists a folder above it removes nothing.
 */
export function entryPageOf(layers) {
  let page;
  for (const layer of layers) {
    let removed = false;
    let own;
    for (const entry of entriesOf(layer)) {
      if (removesEntryPage(entry.name)) removed = true;
      else if (entry.name === ENTRY_PAGE) own = entry.type === '0' ? entry.body : null;
      else if (ANCESTORS.includes(entry.name) && entry.type !== '5') own = null;
    }
    if (removed || own === null) page = undefined;
    if (own !== undefined && own !== null) page = own;
  }
  return page;
}

const elementsOf = (node) => (node.childNodes ?? []).filter((child) => child.tagName !== undefined);

function* everyElement(node) {
  for (const child of elementsOf(node)) {
    yield child;
    yield* everyElement(child);
  }
  if (node.content !== undefined) yield* everyElement(node.content);
}

const attributeOf = (element, name) => element.attrs.find((attribute) => attribute.name === name)?.value;

/**
 * The release versions the entry page names: the content of each `<meta name="neburyx-release-version">` element the HTML parser finds anywhere in the document, with `inHead` telling whether it is a child of the head.
 * Comments, text, scripts, and the values of attributes are not elements, so markup in them is not found.
 */
export function marksOf(html) {
  const document = parse(html);
  const head = [...everyElement(document)].find((element) => element.tagName === 'head');
  return [...everyElement(document)]
    .filter((element) => element.tagName === 'meta' && attributeOf(element, 'name') === MARK_NAME)
    .map((element) => ({ content: attributeOf(element, 'content') ?? '', inHead: head !== undefined && element.parentNode === head }));
}

/** The manifests of an index that name a platform, every one of them, by `os/architecture`, following an index in an index. */
export function manifestsByPlatform(readJson, index) {
  const found = new Map();
  const visit = (descriptor) => {
    if (descriptor.platform) {
      const { os, architecture } = descriptor.platform;
      if (os !== 'unknown') found.set(`${os}/${architecture}`, [...(found.get(`${os}/${architecture}`) ?? []), descriptor]);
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
    const descriptors = platforms.get(platform) ?? [];
    if (descriptors.length === 0) problems.push(`${platform}: no image for the platform`);
    for (const descriptor of descriptors) {
      try {
        const layers = (readJson(descriptor.digest).layers ?? []).map((layer) => decompressed(blob(layer.digest)));
        const page = entryPageOf(layers);
        const marked = page === undefined ? [] : marksOf(page.toString('utf8'));
        if (page === undefined) problems.push(`${platform}: the image has no ${ENTRY_PAGE}`);
        else if (marked.length === 0) problems.push(`${platform}: ${ENTRY_PAGE} does not name the release ${version}`);
        else if (marked.length > 1) problems.push(`${platform}: ${ENTRY_PAGE} holds more than one release mark`);
        else if (marked[0]?.inHead !== true || marked[0].content !== version) problems.push(`${platform}: ${ENTRY_PAGE} does not name the release ${version}`);
      } catch (error) {
        problems.push(`${platform}: the image cannot be read (${error instanceof Error ? error.message : 'unknown error'})`);
      }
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
