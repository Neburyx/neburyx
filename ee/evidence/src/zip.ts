import { crc32 } from 'node:zlib';

export interface ZipEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
}

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const VERSION = 20;
const UTF8_NAMES = 0x0800;
const STORED = 0;
/** 1980-01-01 00:00: a fixed time, so the same entries give the same bytes. */
const DOS_DATE = 0x0021;
const DOS_TIME = 0;
const MAX_VALUE = 0xffffffff;
const MAX_NAME_BYTES = 0xffff;
const END_LENGTH = 22;
const LOCAL_LENGTH = 30;
const CENTRAL_LENGTH = 46;

export class PackZipError extends Error {
  constructor(readonly code: 'not-a-zip' | 'entry-damaged' | 'too-large') {
    super(code === 'too-large' ? 'an entry is too large for a zip without zip64' : code === 'not-a-zip' ? 'the bytes are not a pack zip' : 'a zip entry does not match its header');
    this.name = 'PackZipError';
  }
}

/** A zip of stored (uncompressed) entries as an ordered list of chunks, so a caller can write them to a file without joining them; no zip64, no extra field, no comment. */
export function zipChunks(entries: readonly ZipEntry[]): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const size = entry.bytes.byteLength;
    if (name.length > MAX_NAME_BYTES || size > MAX_VALUE) throw new PackZipError('too-large');
    const crc = crc32(entry.bytes);

    const local = Buffer.alloc(LOCAL_LENGTH + name.length);
    local.writeUInt32LE(LOCAL_SIGNATURE, 0);
    local.writeUInt16LE(VERSION, 4);
    local.writeUInt16LE(UTF8_NAMES, 6);
    local.writeUInt16LE(STORED, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, LOCAL_LENGTH);

    const central = Buffer.alloc(CENTRAL_LENGTH + name.length);
    central.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    central.writeUInt16LE(VERSION, 4);
    central.writeUInt16LE(VERSION, 6);
    central.writeUInt16LE(UTF8_NAMES, 8);
    central.writeUInt16LE(STORED, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, CENTRAL_LENGTH);

    chunks.push(local, entry.bytes);
    centrals.push(central);
    offset += local.length + size;
    if (offset > MAX_VALUE) throw new PackZipError('too-large');
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(END_LENGTH);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  chunks.push(directory, end);
  return chunks;
}

/** Reads a zip of stored entries, as `zipChunks` writes it: the entries back to back from the first byte to the directory, each local header equal to its directory record, the directory ending at the end record. Anything else, and an entry whose size or CRC-32 differs from its header, is refused. */
export function readZip(bytes: Uint8Array): ZipEntry[] {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.length < END_LENGTH || data.readUInt32LE(data.length - END_LENGTH) !== END_SIGNATURE) throw new PackZipError('not-a-zip');
  const total = data.readUInt16LE(data.length - END_LENGTH + 10);
  const directorySize = data.readUInt32LE(data.length - END_LENGTH + 12);
  const directoryStart = data.readUInt32LE(data.length - END_LENGTH + 16);
  if (directoryStart + directorySize !== data.length - END_LENGTH) throw new PackZipError('not-a-zip');
  const entries: ZipEntry[] = [];
  let position = directoryStart;
  let next = 0;
  for (let index = 0; index < total; index += 1) {
    if (position + CENTRAL_LENGTH > directoryStart + directorySize || data.readUInt32LE(position) !== CENTRAL_SIGNATURE) throw new PackZipError('not-a-zip');
    const method = data.readUInt16LE(position + 10);
    const crc = data.readUInt32LE(position + 16);
    const size = data.readUInt32LE(position + 20);
    const nameLength = data.readUInt16LE(position + 28);
    const offset = data.readUInt32LE(position + 42);
    const nameBytes = data.subarray(position + CENTRAL_LENGTH, position + CENTRAL_LENGTH + nameLength);
    position += CENTRAL_LENGTH + nameLength;
    if (method !== STORED || offset !== next || offset + LOCAL_LENGTH + nameLength > directoryStart || data.readUInt32LE(offset) !== LOCAL_SIGNATURE) throw new PackZipError('not-a-zip');
    const start = offset + LOCAL_LENGTH + nameLength;
    if (start + size > directoryStart) throw new PackZipError('entry-damaged');
    const sameHeader =
      data.readUInt16LE(offset + 8) === method &&
      data.readUInt32LE(offset + 14) === crc &&
      data.readUInt32LE(offset + 18) === size &&
      data.readUInt32LE(offset + 22) === size &&
      data.readUInt16LE(offset + 26) === nameLength &&
      data.readUInt16LE(offset + 28) === 0 &&
      data.subarray(offset + LOCAL_LENGTH, start).equals(nameBytes);
    const content = data.subarray(start, start + size);
    if (!sameHeader || crc32(content) !== crc) throw new PackZipError('entry-damaged');
    entries.push({ name: nameBytes.toString('utf8'), bytes: new Uint8Array(content) });
    next = start + size;
  }
  if (position !== directoryStart + directorySize || next !== directoryStart) throw new PackZipError('not-a-zip');
  return entries;
}
