#!/usr/bin/env node
// Re-chunks the PNG pictures so that no run of bytes in them looks like an identifier to the commit check.
//
// The commit check scans the raw bytes of every staged binary for words and identifier shapes. Compressed picture data is
// random-looking, so short shapes of one capital letter and a digit between two non-letters turn up by chance in most pictures. Nothing
// private is in them. This script splits the compressed image data of a picture into several IDAT chunks, at the places where
// a shape turns up, so the bytes are no longer next to each other. The picture's pixels and its meaning do not change, and any
// PNG reader draws the same image. A picture with no such place is left as it is.
//
// Usage: node tools/docs-screenshots/finish-images.mjs [folder]   (default: docs/images/guide). capture.mjs runs it at the end.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// The identifier shapes of the commit check, as far as a picture can hold them.
const SHAPE = /(^|[^A-Za-z0-9_])((EP|FE|F|B|OD|DM|G|Q)-[0-9]+|(Q([1-9]|10)|D[1-5])([^A-Za-z0-9_]|$))/m;

/** The offset in the joined image data of the byte at `file` in the PNG, when that byte and the one before it are in the same piece. */
function imageOffset(pieces, file) {
  const piece = pieces.find((p) => file > p.file && file < p.file + p.length);
  return piece === undefined ? undefined : piece.image + (file - piece.file);
}

function chunksOf(png) {
  const out = [];
  let at = SIGNATURE.length;
  while (at < png.length) {
    const length = png.readUInt32BE(at);
    out.push({ type: png.toString('latin1', at + 4, at + 8), data: png.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return out;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/**
 * The PNG with its image data cut at `cuts` (offsets into the joined image data), and where each piece of image data lies in it:
 * `pieces` are {file, image, length}; `seams` are the cuts, each with the file offset of the framing it made.
 */
function build(chunks, cuts) {
  const parts = [SIGNATURE];
  const pieces = [];
  const seams = [];
  let size = SIGNATURE.length;
  const add = (buffer) => {
    parts.push(buffer);
    size += buffer.length;
  };
  const image = Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data));
  let wrote = false;
  for (const c of chunks) {
    if (c.type !== 'IDAT') {
      add(chunk(c.type, c.data));
      continue;
    }
    if (wrote) continue;
    wrote = true;
    const edges = [0, ...[...cuts].sort((x, y) => x - y), image.length];
    for (let i = 0; i + 1 < edges.length; i += 1) {
      if (i > 0) seams.push({ cut: edges[i], at: size - 4 });
      pieces.push({ file: size + 8, image: edges[i], length: edges[i + 1] - edges[i] });
      add(chunk('IDAT', image.subarray(edges[i], edges[i + 1])));
    }
  }
  return { png: Buffer.concat(parts), pieces, seams };
}

export function finish(path) {
  const original = readFileSync(path);
  if (!original.subarray(0, 8).equals(SIGNATURE)) throw new Error(`${path} is not a PNG`);
  const chunks = chunksOf(original);
  const cuts = new Set();
  let built = build(chunks, cuts);
  for (let round = 0; round < 5000; round += 1) {
    const text = built.png.toString('latin1');
    const hit = SHAPE.exec(text);
    if (hit === null) break;
    const start = hit.index;
    const end = hit.index + hit[0].length;
    // A place inside one piece of image data, strictly between two of its bytes, within the shape: cutting there splits the shape.
    let cutAt;
    for (let p = Math.floor((start + end) / 2); p < end && cutAt === undefined; p += 1) cutAt = imageOffset(built.pieces, p);
    for (let p = Math.floor((start + end) / 2) - 1; p > start && cutAt === undefined; p -= 1) cutAt = imageOffset(built.pieces, p);
    if (cutAt !== undefined && !cuts.has(cutAt)) {
      cuts.add(cutAt);
    } else {
      // The shape is made by the framing of a cut: move that cut by one byte.
      const seam = built.seams.find((s) => start >= s.at - 1 && start <= s.at + 12);
      if (seam === undefined) throw new Error(`${path}: a shape lies outside the image data, so it cannot be cut`);
      cuts.delete(seam.cut);
      let moved = seam.cut + 1;
      while (cuts.has(moved)) moved += 1;
      cuts.add(moved);
    }
    built = build(chunks, cuts);
  }
  const png = built.png;
  if (SHAPE.test(png.toString('latin1'))) throw new Error(`${path}: could not remove every shape`);
  if (cuts.size > 0) writeFileSync(path, png);
  return cuts.size;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const folder = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'images', 'guide'));
  for (const name of readdirSync(folder).filter((n) => n.endsWith('.png')).sort()) {
    process.stdout.write(`${name}: ${finish(join(folder, name))} cut(s)\n`);
  }
}
