// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const FONTS = import.meta.dirname;
const SOURCE = join(FONTS, '..');
const WEIGHTS = [400, 500, 600] as const;
const MONO_WEIGHTS = [400, 500] as const;
const PACKAGED_SUBSETS = ['latin', 'latin-ext'] as const;

function listed(file = 'inter-symbols.txt'): number[] {
  return readFileSync(join(FONTS, file), 'utf8')
    .split('\n')
    .map((line) => line.split('#', 1)[0]?.trim() ?? '')
    .filter((entry) => entry !== '')
    .map((entry) => {
      if (!/^U\+[0-9A-F]{4,6}$/.test(entry)) throw new Error(`not a code point: ${entry}`);
      return Number.parseInt(entry.slice(2), 16);
    });
}

function base128(bytes: Buffer, at: number): { readonly value: number; readonly next: number } {
  let value = 0;
  for (let index = at; index < at + 5; index += 1) {
    const byte = bytes.readUInt8(index);
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return { value, next: index + 1 };
  }
  throw new Error('a woff2 number runs past five bytes');
}

// the indices of the woff2 table directory's known tags that this reader needs by name
const KNOWN_TAGS: Readonly<Record<number, string>> = { 0: 'cmap', 5: 'name', 10: 'glyf', 11: 'loca' };

function woff2Table(woff2: Buffer, wanted: string): Buffer {
  if (woff2.toString('latin1', 0, 4) !== 'wOF2') throw new Error('not a woff2 file');
  const tableCount = woff2.readUInt16BE(12);
  const compressedSize = woff2.readUInt32BE(20);
  let at = 48;
  let streamAt = 0;
  let found: { readonly offset: number; readonly length: number } | undefined;
  for (let table = 0; table < tableCount; table += 1) {
    const flags = woff2.readUInt8(at);
    at += 1;
    const known = flags & 0x3f;
    let tag = KNOWN_TAGS[known] ?? `known ${known}`;
    if (known === 63) {
      tag = woff2.toString('latin1', at, at + 4);
      at += 4;
    }
    const original = base128(woff2, at);
    at = original.next;
    const version = flags >> 6;
    let length = original.value;
    if (tag === 'glyf' || tag === 'loca' ? version === 0 : version !== 0) {
      const transformed = base128(woff2, at);
      at = transformed.next;
      length = transformed.value;
    }
    if (tag === wanted) found = { offset: streamAt, length };
    streamAt += length;
  }
  if (found === undefined) throw new Error(`the woff2 file has no ${wanted} table`);
  const stream = brotliDecompressSync(woff2.subarray(at, at + compressedSize));
  return stream.subarray(found.offset, found.offset + found.length);
}

// every record of a font's name table, by name ID, each in Windows Unicode for US English; a record in any other platform,
// encoding or language fails, so no record goes unread
function fontNames(path: string): Record<number, string> {
  const table = woff2Table(readFileSync(path), 'name');
  const count = table.readUInt16BE(2);
  const strings = table.readUInt16BE(4);
  const names: Record<number, string> = {};
  for (let index = 0; index < count; index += 1) {
    const at = 6 + index * 12;
    const platform = table.readUInt16BE(at);
    const encoding = table.readUInt16BE(at + 2);
    const language = table.readUInt16BE(at + 4);
    const id = table.readUInt16BE(at + 6);
    if (platform !== 3 || encoding !== 1 || language !== 0x409) throw new Error(`name ${id} is in platform ${platform}, encoding ${encoding}, language ${language}`);
    if (id in names) throw new Error(`name ${id} is given twice`);
    const start = strings + table.readUInt16BE(at + 10);
    names[id] = Buffer.from(table.subarray(start, start + table.readUInt16BE(at + 8))).swap16().toString('utf16le');
  }
  return names;
}

// the Unicode maps a browser may choose, the one it prefers first: full Unicode before the Basic Multilingual Plane
const UNICODE_MAPS = [[3, 10], [0, 6], [0, 4], [3, 1], [0, 3], [0, 2], [0, 1], [0, 0]] as const;

function glyphsOf(cmap: Buffer, offset: number): Map<number, number> {
  const glyphs = new Map<number, number>();
  const format = cmap.readUInt16BE(offset);
  if (format === 12) {
    for (let group = 0; group < cmap.readUInt32BE(offset + 12); group += 1) {
      const at = offset + 16 + group * 12;
      const start = cmap.readUInt32BE(at);
      const firstGlyph = cmap.readUInt32BE(at + 8);
      for (let point = start; point <= cmap.readUInt32BE(at + 4); point += 1) if (firstGlyph + point - start !== 0) glyphs.set(point, firstGlyph + point - start);
    }
    return glyphs;
  }
  if (format !== 4) throw new Error(`cmap format ${format} is not read here`);
  const segments = cmap.readUInt16BE(offset + 6) / 2;
  const ends = offset + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const rangeOffsets = deltas + segments * 2;
  for (let segment = 0; segment < segments; segment += 1) {
    const start = cmap.readUInt16BE(starts + segment * 2);
    const end = cmap.readUInt16BE(ends + segment * 2);
    const delta = cmap.readUInt16BE(deltas + segment * 2);
    const rangeAt = rangeOffsets + segment * 2;
    const rangeOffset = cmap.readUInt16BE(rangeAt);
    for (let point = start; point <= end && point !== 0xffff; point += 1) {
      const entry = rangeOffset === 0 ? point : cmap.readUInt16BE(rangeAt + rangeOffset + (point - start) * 2);
      const glyph = rangeOffset !== 0 && entry === 0 ? 0 : (entry + delta) & 0xffff;
      if (glyph !== 0) glyphs.set(point, glyph);
    }
  }
  return glyphs;
}

// the code points of the map a browser prefers, after checking that every other Unicode map gives the same glyphs
function mappedCodePoints(cmap: Buffer): Set<number> {
  const records = Array.from({ length: cmap.readUInt16BE(2) }, (_, index) => ({ platform: cmap.readUInt16BE(4 + index * 8), encoding: cmap.readUInt16BE(6 + index * 8), offset: cmap.readUInt32BE(8 + index * 8) }));
  const maps = UNICODE_MAPS.flatMap(([platform, encoding]) => records.filter((record) => record.platform === platform && record.encoding === encoding)).map((record) => ({ label: `(${record.platform}, ${record.encoding})`, basic: cmap.readUInt16BE(record.offset) === 4, glyphs: glyphsOf(cmap, record.offset) }));
  const [preferred, ...others] = maps;
  if (preferred === undefined) throw new Error('the cmap table has no Unicode map');
  for (const other of others) {
    // a map of the Basic Multilingual Plane is compared with that plane of a full map
    const reach = preferred.basic || other.basic ? 0xffff : 0x10ffff;
    const points = new Set([...preferred.glyphs.keys(), ...other.glyphs.keys()].filter((point) => point <= reach));
    for (const point of points) {
      const chosen = preferred.glyphs.get(point);
      const given = other.glyphs.get(point);
      if (chosen !== given) throw new Error(`the ${other.label} map gives ${name(point)} glyph ${given ?? 'none'}, the ${preferred.label} map glyph ${chosen ?? 'none'}`);
    }
  }
  return new Set(preferred.glyphs.keys());
}

function fontCodePoints(path: string): Set<number> {
  return mappedCodePoints(woff2Table(readFileSync(path), 'cmap'));
}

// the code points every packaged weight of a family maps, in the subsets the app loads
function packagedCodePoints(family = 'inter', weights: readonly number[] = WEIGHTS): Set<number> {
  const resolve = createRequire(import.meta.url).resolve;
  const perWeight = weights.map((weight) => {
    const points = new Set<number>();
    for (const subset of PACKAGED_SUBSETS) {
      const css = resolve(`@fontsource/${family}/${subset}-${weight}.css`);
      for (const point of fontCodePoints(join(css, '..', 'files', `${family}-${subset}-${weight}-normal.woff2`))) points.add(point);
    }
    return points;
  });
  return new Set([...(perWeight[0] ?? [])].filter((point) => perWeight.every((points) => points.has(point))));
}

function fontFaces(): Array<Record<string, string>> {
  const css = readFileSync(join(SOURCE, 'styles', 'fonts.css'), 'utf8');
  return [...css.matchAll(/@font-face\s*{([^}]*)}/g)].map((match) =>
    Object.fromEntries((match[1] ?? '').split(';').map((line) => line.trim()).filter((line) => line !== '').map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon).trim(), line.slice(colon + 1).trim().replaceAll(/\s+/g, ' ')];
    })),
  );
}

interface Found {
  readonly point: number;
  readonly line: number;
}

interface Decoded {
  readonly point: number;
  readonly offset: number;
}

const drawn = (point: number) => point > 0x7e && !(point >= 0x80 && point < 0xa0);

function joinSurrogates(units: readonly Decoded[]): Decoded[] {
  const joined: Decoded[] = [];
  for (let index = 0; index < units.length; index += 1) {
    const high = units[index];
    const low = units[index + 1];
    if (high === undefined) continue;
    if (low !== undefined && high.point >= 0xd800 && high.point <= 0xdbff && low.point >= 0xdc00 && low.point <= 0xdfff) {
      joined.push({ point: (high.point - 0xd800) * 0x400 + (low.point - 0xdc00) + 0x10000, offset: high.offset });
      index += 1;
    } else joined.push(high);
  }
  return joined;
}

const escapeValue = (hex: string | undefined) => (hex !== undefined && /^[0-9a-fA-F]+$/.test(hex) ? Number.parseInt(hex, 16) : undefined);

// the characters of a string or template between two offsets of the source, its escapes decoded unless the text is raw
function scriptText(source: string, from: number, to: number, raw = false): Decoded[] {
  const units: Decoded[] = [];
  for (let at = from; at < to; ) {
    if (raw || source[at] !== '\\') {
      const point = source.codePointAt(at) ?? 0;
      units.push({ point, offset: at });
      at += point > 0xffff ? 2 : 1;
      continue;
    }
    const next = source[at + 1] ?? '';
    const close = next === 'u' && source[at + 2] === '{' ? source.indexOf('}', at + 3) : -1;
    const braced = close >= 0 && close < to ? escapeValue(source.slice(at + 3, close)) : undefined;
    const width = next === 'u' ? 4 : next === 'x' ? 2 : 0;
    const fixed = width > 0 && at + 2 + width <= to ? escapeValue(source.slice(at + 2, at + 2 + width)) : undefined;
    if (braced !== undefined && braced <= 0x10ffff) {
      units.push({ point: braced, offset: at });
      at = close + 1;
    } else if (fixed !== undefined) {
      units.push({ point: fixed, offset: at });
      at += 2 + width;
    } else if (next === 'u' || next === 'x') {
      // an escape a tagged template may leave undecoded: its characters are plain text
      units.push({ point: 0x5c, offset: at });
      at += 1;
    } else if (next === '\r' && source[at + 2] === '\n') {
      at += 3;
    } else if ('\r\n  '.includes(next)) {
      at += 2;
    } else {
      const point = source.codePointAt(at + 1) ?? 0;
      units.push({ point, offset: at });
      at += point > 0xffff ? 3 : 2;
    }
  }
  return joinSurrogates(units);
}

const ENTITIES: Readonly<Record<string, number>> = { amp: 0x26, lt: 0x3c, gt: 0x3e, quot: 0x22, apos: 0x27, nbsp: 0xa0 };

// the characters of JSX text or a JSX attribute between two offsets, character references decoded
function jsxText(source: string, from: number, to: number, where: (offset: number) => string): Decoded[] {
  const decoded: Decoded[] = [];
  for (let at = from; at < to; ) {
    const reference = source[at] === '&' ? /^&(?:#[xX]([0-9a-fA-F]+)|#([0-9]+)|([A-Za-z][A-Za-z0-9]*));/.exec(source.slice(at, to)) : null;
    if (reference === null) {
      const point = source.codePointAt(at) ?? 0;
      decoded.push({ point, offset: at });
      at += point > 0xffff ? 2 : 1;
      continue;
    }
    const [whole, hex, decimal, named] = reference;
    const point = hex === undefined ? (decimal === undefined ? (Object.hasOwn(ENTITIES, named ?? '') ? ENTITIES[named ?? ''] : undefined) : Number.parseInt(decimal, 10)) : Number.parseInt(hex, 16);
    if (point === undefined) throw new Error(`${where(at)}: ${whole} is not read here; write the character itself`);
    if (point === 0 || (point >= 0xd800 && point <= 0xdfff) || point > 0x10ffff) throw new Error(`${where(at)}: ${whole} is not a character`);
    decoded.push({ point, offset: at });
    at += whole.length;
  }
  return decoded;
}

// the text of every string, template, JSX text and JSX attribute in a script, decoded; comments and regular expressions draw nothing
function scriptSymbols(text: string, tsx: boolean, path = 'scan'): Found[] {
  const file = ts.createSourceFile(tsx ? 'scan.tsx' : 'scan.ts', text, ts.ScriptTarget.Latest, true, tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lineOf = (offset: number) => file.getLineAndCharacterOfPosition(offset).line + 1;
  const where = (offset: number) => `${path}:${lineOf(offset)}`;
  const decoded: Decoded[] = [];
  // String.raw draws its own literal fragments as written
  const rawTag = (node: ts.Node) => ts.isTaggedTemplateExpression(node) && node.tag.getText(file) === 'String.raw';
  const tagged = (node: ts.Node) =>
    (ts.isNoSubstitutionTemplateLiteral(node) && ts.isTaggedTemplateExpression(node.parent) && node.parent.template === node && rawTag(node.parent)) ||
    (ts.isTemplateHead(node) && ts.isTemplateExpression(node.parent) && node.parent.head === node && rawTag(node.parent.parent)) ||
    ((ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && ts.isTemplateSpan(node.parent) && node.parent.literal === node && rawTag(node.parent.parent.parent));
  // a stretch of plain ASCII with no backslash and no ampersand draws nothing and decodes to itself, so it is not read character by character
  const quiet = (from: number, to: number) => !/[^\x00-\x7e]|[\\&]/.test(text.slice(from, to));
  const visit = (node: ts.Node) => {
    // the start of a node is read only for the few kinds that hold text, which saves part of the time spent visiting a parsed file
    const start = ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node) ? node.getStart(file) : 0;
    if (ts.isJsxText(node)) {
      if (!quiet(node.pos, node.end)) decoded.push(...jsxText(text, node.pos, node.end, where));
    }
    else if (ts.isStringLiteral(node) && ts.isJsxAttribute(node.parent)) {
      if (!quiet(start + 1, node.end - 1)) decoded.push(...jsxText(text, start + 1, node.end - 1, where));
    }
    else if (ts.isStringLiteral(node)) {
      if (!quiet(start + 1, node.end - 1)) decoded.push(...scriptText(text, start + 1, node.end - 1));
    }
    else if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateTail(node)) {
      if (!quiet(start + 1, node.end - 1)) decoded.push(...scriptText(text, start + 1, node.end - 1, tagged(node)));
    }
    else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node)) {
      if (!quiet(start + 1, node.end - 2)) decoded.push(...scriptText(text, start + 1, node.end - 2, tagged(node)));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return decoded.filter(({ point }) => drawn(point)).map(({ point, offset }) => ({ point, line: lineOf(offset) }));
}

const CSS_HEX = /^[0-9a-fA-F]{1,6}/;

// every character of a stylesheet outside its comments, escapes decoded as CSS decodes them
function stylesheetSymbols(text: string): Found[] {
  const decoded: Decoded[] = [];
  let quote: string | undefined;
  for (let at = 0; at < text.length; ) {
    if (quote === undefined && text.startsWith('/*', at)) {
      const end = text.indexOf('*/', at + 2);
      at = end < 0 ? text.length : end + 2;
      continue;
    }
    const character = text[at] ?? '';
    if (character === '\\') {
      const hex = CSS_HEX.exec(text.slice(at + 1, at + 7))?.[0];
      if (hex !== undefined) {
        const value = Number.parseInt(hex, 16);
        decoded.push({ point: value === 0 || (value >= 0xd800 && value <= 0xdfff) || value > 0x10ffff ? 0xfffd : value, offset: at });
        at += 1 + hex.length;
        if (text.startsWith('\r\n', at)) at += 2;
        else if (' \t\n\r\f'.includes(text[at] ?? 'x')) at += 1;
      } else if (at + 1 >= text.length || '\n\r\f'.includes(text[at + 1] ?? '')) {
        at += 2;
      } else {
        const point = text.codePointAt(at + 1) ?? 0;
        decoded.push({ point, offset: at });
        at += point > 0xffff ? 3 : 2;
      }
      continue;
    }
    if (quote === undefined && (character === '"' || character === "'")) quote = character;
    else if (character === quote) quote = undefined;
    const point = text.codePointAt(at) ?? 0;
    decoded.push({ point, offset: at });
    at += point > 0xffff ? 2 : 1;
  }
  const lineOf = (offset: number) => text.slice(0, offset).split('\n').length;
  return decoded.filter(({ point }) => drawn(point)).map(({ point, offset }) => ({ point, line: lineOf(offset) }));
}

interface Use {
  readonly point: number;
  readonly where: string;
}

// A script can draw a symbol only through a character past the plain ASCII range, a \u or \x escape or a character reference, so a file with none of the three is not parsed:
// parsing every file of the tree with the compiler is what made the scan take over 5 s on a busy runner.
const mayDraw = (text: string) => /[^\x00-\x7e]|\\[ux]|&[#A-Za-z]/.test(text);

function uses(): Use[] {
  const files = readdirSync(SOURCE, { recursive: true, encoding: 'utf8' }).filter((name) => /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name));
  return files.flatMap((name) => {
    const text = readFileSync(join(SOURCE, name), 'utf8');
    if (!name.endsWith('.css') && !mayDraw(text)) return [];
    const found = name.endsWith('.css') ? stylesheetSymbols(text) : scriptSymbols(text, name.endsWith('.tsx'), name);
    return found.map(({ point, line }) => ({ point, where: `${name}:${line}` }));
  });
}

function name(point: number): string {
  return `U+${point.toString(16).toUpperCase().padStart(4, '0')} ${String.fromCodePoint(point)}`;
}

function rangePoints(range: string): number[] {
  return range.split(',').flatMap((part) => {
    const entry = /^U\+([0-9A-F]{4,6})(?:-([0-9A-F]{4,6}))?$/.exec(part.trim());
    if (entry === null) throw new Error(`not a unicode-range entry: ${part.trim()}`);
    const start = Number.parseInt(entry[1] ?? '', 16);
    const end = entry[2] === undefined ? start : Number.parseInt(entry[2], 16);
    if (end < start) throw new Error(`a reversed unicode-range entry: ${part.trim()}`);
    return Array.from({ length: end - start + 1 }, (_, offset) => start + offset);
  });
}

function format4(segments: ReadonlyArray<{ readonly start: number; readonly end: number; readonly delta: number; readonly glyphs?: readonly number[] }>): Buffer {
  const all = [...segments, { start: 0xffff, end: 0xffff, delta: 1 }];
  const glyphWords = all.flatMap((segment) => ('glyphs' in segment ? segment.glyphs : undefined) ?? []);
  const length = 16 + all.length * 8 + glyphWords.length * 2;
  const table = Buffer.alloc(length);
  table.writeUInt16BE(4, 0);
  table.writeUInt16BE(length, 2);
  table.writeUInt16BE(all.length * 2, 6);
  const ends = 14;
  const starts = ends + all.length * 2 + 2;
  const deltas = starts + all.length * 2;
  const rangeOffsets = deltas + all.length * 2;
  let glyphAt = rangeOffsets + all.length * 2;
  all.forEach((segment, index) => {
    table.writeUInt16BE(segment.end, ends + index * 2);
    table.writeUInt16BE(segment.start, starts + index * 2);
    table.writeUInt16BE(segment.delta & 0xffff, deltas + index * 2);
    const glyphs = 'glyphs' in segment ? segment.glyphs : undefined;
    if (glyphs === undefined) return;
    table.writeUInt16BE(glyphAt - (rangeOffsets + index * 2), rangeOffsets + index * 2);
    for (const glyph of glyphs) {
      table.writeUInt16BE(glyph, glyphAt);
      glyphAt += 2;
    }
  });
  return table;
}

function format12(groups: ReadonlyArray<{ readonly start: number; readonly end: number; readonly glyph: number }>): Buffer {
  const table = Buffer.alloc(16 + groups.length * 12);
  table.writeUInt16BE(12, 0);
  table.writeUInt32BE(table.length, 4);
  table.writeUInt32BE(groups.length, 12);
  groups.forEach((group, index) => {
    table.writeUInt32BE(group.start, 16 + index * 12);
    table.writeUInt32BE(group.end, 20 + index * 12);
    table.writeUInt32BE(group.glyph, 24 + index * 12);
  });
  return table;
}

function cmapOf(...maps: ReadonlyArray<{ readonly platform: number; readonly encoding: number; readonly table: Buffer }>): Buffer {
  const header = Buffer.alloc(4 + maps.length * 8);
  header.writeUInt16BE(maps.length, 2);
  let offset = header.length;
  maps.forEach((map, index) => {
    header.writeUInt16BE(map.platform, 4 + index * 8);
    header.writeUInt16BE(map.encoding, 6 + index * 8);
    header.writeUInt32BE(offset, 8 + index * 8);
    offset += map.table.length;
  });
  return Buffer.concat([header, ...maps.map((map) => map.table)]);
}

const bmp = (table: Buffer) => cmapOf({ platform: 3, encoding: 1, table });

describe('the Inter symbol subset', () => {
  const symbols = listed();
  const sorted = [...symbols].sort((a, b) => a - b).map(name);

  // The scan reads every script of the source tree and parses each one that may draw a symbol with the TypeScript compiler: about 0.3 s alone and over 5 s
  // on the runner of CI while the tests of every package ran at once (runs 47033268705 and 47035792742). No file can be left out of the reading, so the test is given the time.
  it('accounts for every scanned UI symbol in the Inter stack', { timeout: 30_000 }, () => {
    const served = new Set([...packagedCodePoints(), ...symbols]);
    expect(uses().filter((use) => !served.has(use.point)).map((use) => `${use.where} ${name(use.point)}`)).toEqual([]);
  });

  it('reads a script as able to draw a symbol when it holds a character past ASCII, a \\u or \\x escape or a character reference', () => {
    for (const text of ['const a = "\\u2192";', 'const a = "\\x7f";', 'const a = "\\u{2192}";', 'const a = <b>&rarr;</b>;', 'const a = "\u2192";', "const a = 'é';"]) expect(mayDraw(text), text).toBe(true);
    for (const text of ['const a = "plain" && b;', 'const a = `line\\n`;']) expect(mayDraw(text), text).toBe(false);
  });

  it('lists only symbols the packaged latin subsets leave out', () => {
    const packaged = packagedCodePoints();
    expect(symbols.filter((point) => packaged.has(point)).map(name)).toEqual([]);
  });

  it('has a font file for each weight that maps exactly the listed symbols', () => {
    for (const weight of WEIGHTS) expect([...fontCodePoints(join(FONTS, `inter-symbols-${weight}.woff2`))].sort((a, b) => a - b).map(name), `${weight}`).toEqual(sorted);
  });

  it('loads each weight from its own file for exactly the listed symbols', () => {
    const rules = fontFaces().filter((rule) => rule['font-family'] === "'Inter'");
    expect(rules.map(({ 'unicode-range': range, ...rest }) => rest)).toEqual(WEIGHTS.map((weight) => ({ 'font-family': "'Inter'", 'font-style': 'normal', 'font-display': 'swap', 'font-weight': `${weight}`, src: `url(../fonts/inter-symbols-${weight}.woff2) format('woff2')` })));
    for (const rule of rules) expect(rangePoints(rule['unicode-range'] ?? '').map(name)).toEqual(sorted);
  });

  it('finds a symbol written out or escaped in strings, templates and JSX, and skips comments and regular expressions', () => {
    const points = (text: string, tsx = false) => scriptSymbols(text, tsx).map((found) => found.point);
    expect(points("const label = 'Next →';")).toEqual([0x2192]);
    expect(points("const mark = '\\u2713';")).toEqual([0x2713]);
    expect(points("const face = '\\uD83D\\uDE00';")).toEqual([0x1f600]);
    expect(points("const shown = '\\\\u2603';")).toEqual([]);
    expect(points('const line = `${count} ≥ ${limit}`;')).toEqual([0x2265]);
    expect(points('const cell = <span title="⌘ K">Open ↗</span>;', true)).toEqual([0x2318, 0x2197]);
    expect(points('const cell = <span title="&#x2603;">&#9731; &amp; &nbsp;</span>;', true)).toEqual([0x2603, 0x2603, 0xa0]);
    expect(() => points('const cell = <span>&hearts;</span>;', true)).toThrow('&hearts;');
    expect(() => scriptSymbols('const a = 1;\nconst cell = <span>&constructor;</span>;', true, 'cells.tsx')).toThrow('cells.tsx:2: &constructor; is not read here');
    expect(() => scriptSymbols('const cell = <span title="&#x110000;" />;', true, 'cells.tsx')).toThrow('cells.tsx:1: &#x110000; is not a character');
    expect(points('const shown = String.raw`\\u{`;')).toEqual([]);
    expect(points('const shown = String.raw`\\u2603 ${a} \\u2603`;')).toEqual([]);
    expect(points('const shown = tag`\\u{110000}`;')).toEqual([]);
    expect(points('const first = (parts) => parts[0]; const shown = first`\\u2603`;')).toEqual([0x2603]);
    expect(points('const shown = String.raw`${`\\u2603`}`;')).toEqual([0x2603]);
    expect(points('// moves → right\n/* keeps ≥ two */ const plain = 1;')).toEqual([]);
    expect(points('const spaces = /[\\s ]/g;')).toEqual([]);
    expect(scriptSymbols("const a = 1;\nconst b = '→';", false)).toEqual([{ point: 0x2192, line: 2 }]);
    expect(scriptSymbols('const lines = `one\n→ ${a} two\n✓`;', false)).toEqual([{ point: 0x2192, line: 2 }, { point: 0x2713, line: 3 }]);
  });

  it('finds a symbol written out or escaped in a stylesheet, and skips its comments', () => {
    const points = (text: string) => stylesheetSymbols(text).map((found) => found.point);
    expect(points("a::after { content: '\\25BE'; }")).toEqual([0x25be]);
    expect(points("a::after { content: '\\5D0'; }")).toEqual([0x5d0]);
    expect(points("a::after { content: '\\2192 x'; }")).toEqual([0x2192]);
    expect(points("/* a → b */ a::after { content: '✓'; }")).toEqual([0x2713]);
    expect(points("a::after { content: '\\\\2603'; }")).toEqual([]);
    expect(points('a::after { content: "/*☃*/"; }')).toEqual([0x2603]);
    expect(points('a::after { content: "it\\"s /* ☃ */"; }')).toEqual([0x2603]);
    expect(points("a::after { content: '\\😀'; }")).toEqual([0x1f600]);
    expect(points("a::after { content: '\\110000'; }")).toEqual([0xfffd]);
    expect(points("a::after { content: '\\0 \\D800'; }")).toEqual([0xfffd, 0xfffd]);
    expect(stylesheetSymbols("/* one\ntwo */\na::after { content: '→'; }")).toEqual([{ point: 0x2192, line: 3 }]);
  });

  it('reads a glyph map as a browser does: the delta added to a glyph array entry, a group from glyph zero', () => {
    expect([...mappedCodePoints(bmp(format4([{ start: 0x41, end: 0x42, delta: 0, glyphs: [5, 0] }])))]).toEqual([0x41]);
    expect([...mappedCodePoints(bmp(format4([{ start: 0x41, end: 0x42, delta: -7, glyphs: [7, 9] }])))]).toEqual([0x42]);
    expect([...mappedCodePoints(bmp(format4([{ start: 0x41, end: 0x42, delta: -0x41 }])))]).toEqual([0x42]);
    expect([...mappedCodePoints(bmp(format12([{ start: 0x2190, end: 0x2192, glyph: 0 }])))]).toEqual([0x2191, 0x2192]);
  });

  it('reads the full Unicode map when the font has both, and fails when two Unicode maps disagree', () => {
    const basic = { platform: 3, encoding: 1, table: format4([{ start: 0x2190, end: 0x2192, delta: 1 - 0x2190 }]) };
    const full = (glyph: number) => ({ platform: 3, encoding: 10, table: format12([{ start: 0x2190, end: 0x2192, glyph: 1 }, { start: 0x1f600, end: 0x1f600, glyph }]) });
    expect([...mappedCodePoints(cmapOf(basic, full(4))).values()]).toEqual([0x2190, 0x2191, 0x2192, 0x1f600]);
    const conflicting = { platform: 3, encoding: 10, table: format12([{ start: 0x2190, end: 0x2192, glyph: 2 }]) };
    expect(() => mappedCodePoints(cmapOf(basic, conflicting))).toThrow(/gives U\+2190/);
    const withoutArrow = { platform: 0, encoding: 3, table: format4([{ start: 0x2190, end: 0x2191, delta: 1 - 0x2190 }]) };
    expect(() => mappedCodePoints(cmapOf(basic, withoutArrow))).toThrow('the (0, 3) map gives U+2192 → glyph none');
    const shorterFull = { platform: 3, encoding: 10, table: format12([{ start: 0x2190, end: 0x2191, glyph: 1 }]) };
    expect(() => mappedCodePoints(cmapOf(basic, shorterFull))).toThrow('the (3, 1) map gives U+2192 → glyph 3');
  });
});

describe('the IBM Plex Mono symbol subset', () => {
  const symbols = listed('plex-mono-symbols.txt');
  const sorted = [...symbols].sort((a, b) => a - b).map(name);
  const file = (weight: number) => join(FONTS, `plex-mono-symbols-${weight}.woff2`);

  it('lists the two arrows', () => {
    expect(sorted).toEqual([0x2190, 0x2192].map(name));
  });

  it('lists only symbols that no packaged IBM Plex Mono weight has', () => {
    for (const weight of MONO_WEIGHTS) {
      const packaged = packagedCodePoints('ibm-plex-mono', [weight]);
      expect(symbols.filter((point) => packaged.has(point)).map(name), `${weight}`).toEqual([]);
    }
  });

  it('has a font file for each packaged weight that maps exactly the listed symbols', () => {
    for (const weight of MONO_WEIGHTS) expect([...fontCodePoints(file(weight))].sort((a, b) => a - b).map(name), `${weight}`).toEqual(sorted);
  });

  it('loads them under their own name, in each packaged weight, for exactly the listed symbols', () => {
    const rules = fontFaces().filter((rule) => rule['font-family'] === "'Neburyx Mono Symbols'");
    expect(rules.map(({ 'unicode-range': range, ...rest }) => rest)).toEqual(MONO_WEIGHTS.map((weight) => ({ 'font-family': "'Neburyx Mono Symbols'", 'font-style': 'normal', 'font-display': 'swap', 'font-weight': `${weight}`, src: `url(../fonts/plex-mono-symbols-${weight}.woff2) format('woff2')` })));
    for (const rule of rules) expect(rangePoints(rule['unicode-range'] ?? '').map(name)).toEqual(sorted);
  });

  it('declares no other font family', () => {
    expect([...new Set(fontFaces().map((rule) => rule['font-family']))]).toEqual(["'Inter'", "'Neburyx Mono Symbols'"]);
  });

  it('stands right after IBM Plex Mono in the monospace stack', () => {
    const tokens = readFileSync(join(SOURCE, 'styles', 'tokens.css'), 'utf8');
    expect(/--font-mono:\s*'IBM Plex Mono', 'Neburyx Mono Symbols', /.test(tokens)).toBe(true);
  });

  it('carries names of its own, since the licence reserves the name Plex, and keeps the copyright, trademark and licence', () => {
    const kept = {
      0: 'Copyright 2017 IBM Corp. All rights reserved.',
      5: 'Version 2.005',
      7: 'IBM Plex® is a trademark of IBM Corp, registered in many jurisdictions worldwide.',
      8: 'Bold Monday',
      9: 'Mike Abbink, Paul van der Laan, Pieter van Rosmalen',
      11: 'http://www.boldmonday.com',
      12: 'http://www.ibm.com',
      13: 'This Font Software is licensed under the SIL Open Font License, Version 1.1. This license is available with a FAQ at: http://scripts.sil.org/OFL',
      14: 'http://scripts.sil.org/OFL',
      19: 'How razorback-jumping frogs can level six piqued gymnasts!',
    };
    expect(fontNames(file(400))).toEqual({ ...kept, 1: 'Neburyx Mono Symbols', 2: 'Regular', 3: 'Neburyx Mono Symbols Regular 2.005', 4: 'Neburyx Mono Symbols Regular', 6: 'NeburyxMonoSymbols-Regular' });
    expect(fontNames(file(500))).toEqual({ ...kept, 1: 'Neburyx Mono Symbols Medium', 2: 'Regular', 3: 'Neburyx Mono Symbols Medium 2.005', 4: 'Neburyx Mono Symbols Medium', 6: 'NeburyxMonoSymbols-Medium', 16: 'Neburyx Mono Symbols', 17: 'Medium' });
  });
});
