import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, zstdCompressSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import * as check from '../../../deploy/docker/check-release-version.mjs';
import { repoRoot } from './workspace.js';

const SCRIPT = join(repoRoot, 'deploy/docker/check-release-version.mjs');
const made: string[] = [];
afterAll(() => {
  for (const folder of made) rmSync(folder, { recursive: true, force: true });
});

interface Entry {
  readonly name: string;
  readonly type?: string;
  readonly body?: string;
}

function header(name: string, type: string, size: number | string): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100);
  block.write('0000644\0', 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(typeof size === 'string' ? `${size}\0` : `${size.toString(8).padStart(11, '0')}\0`, 124);
  block.write('00000000000\0', 136);
  block.write('        ', 148);
  block.write(type, 156);
  block.write('ustar\0', 257);
  block.write('00', 263);
  block.write(`${[...block].reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

function padded(body: Buffer): Buffer {
  return Buffer.concat([body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

/** A tar layer; a name over 100 bytes goes in a PAX record, as the image builder writes it. */
function layer(entries: readonly Entry[], trailer = true): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const body = Buffer.from(entry.body ?? '');
    const type = entry.type ?? '0';
    let short = entry.name;
    if (Buffer.byteLength(entry.name) > 100) {
      const record = ` path=${entry.name}\n`;
      const length = String(record.length + String(record.length).length);
      const text = Buffer.from(`${length}${record}`);
      parts.push(header('PaxHeader', 'x', text.length), padded(text));
      short = entry.name.slice(0, 90);
    }
    parts.push(header(short, type, type === '0' ? body.length : 0), type === '0' ? padded(body) : Buffer.alloc(0));
  }
  if (trailer) parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

const PAGE = (version: string | undefined) => `<html><head>${version === undefined ? '' : check.releaseMark(version)}</head></html>`;
const entryPage = (version: string | undefined): Entry[] => [{ name: 'app/web/', type: '5' }, { name: 'app/web/index.html', body: PAGE(version) }];

type Compression = 'none' | 'gzip' | 'zstd';
interface Image {
  readonly layers: readonly (readonly Entry[])[];
  readonly compression?: Compression;
  /** Bytes put in the image as layers after the ones above, as they are. */
  readonly raw?: readonly Buffer[];
}

function digestOf(bytes: Buffer): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/** An unpacked OCI archive of one index with the given images by platform, and an attestation manifest that names none. */
function archive(images: Readonly<Record<string, Image | readonly Image[]>>): string {
  const folder = mkdtempSync(join(tmpdir(), 'release-version-'));
  made.push(folder);
  mkdirSync(join(folder, 'blobs/sha256'), { recursive: true });
  const put = (bytes: Buffer): string => {
    const digest = digestOf(bytes);
    writeFileSync(join(folder, 'blobs', digest.replace(':', '/')), bytes);
    return digest;
  };
  const manifests = Object.entries(images).flatMap(([platform, given]) => (Array.isArray(given) ? given : [given]).map((image: Image) => {
    const [os, architecture] = platform.split('/');
    const layers = [
      ...image.layers.map((entries) => {
        const tar = layer(entries);
        return image.compression === 'gzip' ? gzipSync(tar) : image.compression === 'zstd' ? zstdCompressSync(tar) : tar;
      }),
      ...(image.raw ?? []),
    ].map((bytes) => ({ mediaType: 'application/vnd.oci.image.layer.v1.tar', digest: put(bytes), size: bytes.length }));
    const manifest = Buffer.from(JSON.stringify({ schemaVersion: 2, layers }));
    return { mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: put(manifest), size: manifest.length, platform: { os, architecture } };
  }));
  const attestation = Buffer.from(JSON.stringify({ schemaVersion: 2, layers: [] }));
  manifests.push({ mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: put(attestation), size: attestation.length, platform: { os: 'unknown', architecture: 'unknown' } });
  const index = Buffer.from(JSON.stringify({ schemaVersion: 2, manifests }));
  writeFileSync(join(folder, 'index.json'), JSON.stringify({ schemaVersion: 2, manifests: [{ mediaType: 'application/vnd.oci.image.index.v1+json', digest: put(index), size: index.length }] }));
  return folder;
}

const both = (image: Image): Record<string, Image> => ({ 'linux/amd64': image, 'linux/arm64': image });
const FILES_AROUND: Entry[] = [{ name: 'app/dist/main.js', body: 'x' }, { name: 'app/ee/index.html', body: PAGE('1.2.3') }];

describe('the release version of the web app in an unpacked image', () => {
  it('passes when both platforms have an entry page that names the release', () => {
    expect(check.releaseProblems(archive(both({ layers: [FILES_AROUND, entryPage('1.2.3')] })), '1.2.3')).toEqual([]);
  });

  it.each<Compression>(['none', 'gzip', 'zstd'])('reads a %s layer', (compression) => {
    expect(check.releaseProblems(archive(both({ layers: [entryPage('1.2.3')], compression })), '1.2.3')).toEqual([]);
    expect(check.releaseProblems(archive(both({ layers: [entryPage(undefined)], compression })), '1.2.3')).toHaveLength(2);
  });

  it('fails for the platform whose page names no release, naming that platform only', () => {
    const folder = archive({ 'linux/amd64': { layers: [entryPage('1.2.3')] }, 'linux/arm64': { layers: [entryPage(undefined)] } });
    expect(check.releaseProblems(folder, '1.2.3')).toEqual(['linux/arm64: app/web/index.html does not name the release 1.2.3']);
  });

  it('fails for the platform whose page names another release', () => {
    const folder = archive({ 'linux/amd64': { layers: [entryPage('1.2.3')] }, 'linux/arm64': { layers: [entryPage('1.2.2')] } });
    expect(check.releaseProblems(folder, '1.2.3')).toEqual(['linux/arm64: app/web/index.html does not name the release 1.2.3']);
  });

  it('does not take a longer version for the release, nor the mark outside the meta tag', () => {
    expect(check.releaseProblems(archive(both({ layers: [entryPage('1.2.30')] })), '1.2.3')).toHaveLength(2);
    const text = { name: 'app/web/index.html', body: `<p>neburyx-release-version 1.2.3</p>` };
    expect(check.releaseProblems(archive(both({ layers: [[text]] })), '1.2.3')).toHaveLength(2);
  });

  it('fails when the mark is in another file and not in the entry page', () => {
    const folder = archive(both({ layers: [[{ name: 'app/web/other.html', body: PAGE('1.2.3') }, { name: 'app/ee/index.html', body: PAGE('1.2.3') }, { name: 'app/web/index.html', body: PAGE(undefined) }]] }));
    expect(check.releaseProblems(folder, '1.2.3')).toHaveLength(2);
  });

  it('fails when the layer that held the mark was replaced by a later one, and passes when the later layer holds it', () => {
    expect(check.releaseProblems(archive(both({ layers: [entryPage('1.2.3'), entryPage(undefined)] })), '1.2.3')).toHaveLength(2);
    expect(check.releaseProblems(archive(both({ layers: [entryPage(undefined), entryPage('1.2.3')] })), '1.2.3')).toEqual([]);
  });

  it.each([
    ['the page', [{ name: 'app/web/.wh.index.html', body: '' }]],
    ['the folder of the page', [{ name: 'app/.wh.web', body: '' }]],
    ['the content of its folder', [{ name: 'app/web/.wh..wh..opq', body: '' }]],
    ['the app', [{ name: '.wh.app', body: '' }]],
  ])('fails when a later layer removes %s', (_name, removal) => {
    const folder = archive(both({ layers: [entryPage('1.2.3'), removal] }));
    expect(check.releaseProblems(folder, '1.2.3')).toEqual(['linux/amd64: the image has no app/web/index.html', 'linux/arm64: the image has no app/web/index.html']);
  });

  it.each([
    ['a path with a dot segment', 'app/web/./index.html'],
    ['a path with a double slash', 'app//web/index.html'],
    ['a path with a leading dot and slash', './app/web/index.html'],
    ['a path that climbs out and back', 'app/other/../web/index.html'],
  ])('sees %s as the entry page', (_name, name) => {
    const unversioned = [{ name, body: PAGE(undefined) }];
    expect(check.releaseProblems(archive(both({ layers: [entryPage('1.2.3'), unversioned] })), '1.2.3')).toHaveLength(2);
    expect(check.releaseProblems(archive(both({ layers: [entryPage(undefined), [{ name, body: PAGE('1.2.3') }]] })), '1.2.3')).toEqual([]);
    const whiteout = [{ name: name.replace('index.html', '.wh.index.html'), body: '' }];
    expect(check.releaseProblems(archive(both({ layers: [entryPage('1.2.3'), whiteout] })), '1.2.3')).toHaveLength(2);
  });

  it.each([
    ['an opaque marker at the root', [{ name: '.wh..wh..opq', body: '' }]],
    ['a link where the page was', [{ name: 'app/web/index.html', type: '2' }]],
    ['a link where its folder was', [{ name: 'app/web', type: '2' }]],
    ['a link where the app was', [{ name: 'app', type: '2' }]],
    ['a file where its folder was', [{ name: 'app/web', body: 'x' }]],
    ['a folder where the page was', [{ name: 'app/web/index.html', type: '5' }]],
  ])('fails when a later layer puts %s', (_name, replacement) => {
    const folder = archive(both({ layers: [entryPage('1.2.3'), replacement] }));
    expect(check.releaseProblems(folder, '1.2.3')).toEqual(['linux/amd64: the image has no app/web/index.html', 'linux/arm64: the image has no app/web/index.html']);
  });

  it('keeps the page when a later layer lists its folders and adds no other thing there', () => {
    expect(check.releaseProblems(archive(both({ layers: [entryPage('1.2.3'), [{ name: 'app/', type: '5' }, { name: 'app/web/', type: '5' }]] })), '1.2.3')).toEqual([]);
  });

  it.each<[string, Buffer]>([
    ['text that is not a tar', Buffer.from('not a tar'.repeat(100))],
    ['a layer of zero bytes', Buffer.alloc(0)],
    ['a layer cut inside an entry', layer([{ name: 'app/other.txt', body: 'x'.repeat(2000) }], false).subarray(0, 900)],
    ['a layer with no end marker', layer([{ name: 'app/other.txt', body: 'x' }], false)],
    ['a layer cut inside a header', layer([{ name: 'app/other.txt', body: 'x' }]).subarray(0, 700)],
  ])('fails for %s after a good page, and does not skip it', (_name, raw) => {
    const problems = check.releaseProblems(archive(both({ layers: [entryPage('1.2.3')], raw: [raw] })), '1.2.3');
    expect(problems).toHaveLength(2);
    for (const problem of problems) expect(problem).toMatch(/^linux\/(?:amd64|arm64): the image cannot be read \(/u);
  });

  it('fails for a size that is not a number, in a header whose checksum is right', () => {
    const broken = Buffer.concat([header('app/other.txt', '0', 'zzzzzzzzzzz'), Buffer.alloc(1024)]);
    expect(check.releaseProblems(archive(both({ layers: [entryPage('1.2.3')], raw: [broken] })), '1.2.3')).toHaveLength(2);
    expect(() => [...check.entriesOf(broken)]).toThrow(/entry size is not a number/u);
  });

  it.each([
    ['a length that is too short', '5 path=app/other.txt\n'],
    ['a length that is too long', '99 path=app/other.txt\n'],
    ['a record with no equals sign', '15 pathapp/other\n'],
    ['a record with no newline', '21 path=app/other.txt!'],
    ['a length that is not a number', 'xx path=app/other.txt\n'],
    ['a size', '13 size=1000\n'],
  ])('fails for a PAX header with %s, after a good page', (_name, text) => {
    const body = Buffer.from(text);
    const broken = Buffer.concat([header('PaxHeader', 'x', body.length), padded(body), header('app/other.txt', '0', 0), Buffer.alloc(1024)]);
    const problems = check.releaseProblems(archive(both({ layers: [entryPage('1.2.3')], raw: [broken] })), '1.2.3');
    expect(problems).toHaveLength(2);
    expect(() => [...check.entriesOf(broken)]).toThrow(/PAX/u);
  });

  it('checks every image of a platform, and fails when one of two names no release', () => {
    const folder = archive({ 'linux/amd64': [{ layers: [entryPage(undefined)] }, { layers: [entryPage('1.2.3')] }], 'linux/arm64': { layers: [entryPage('1.2.3')] } });
    expect(check.releaseProblems(folder, '1.2.3')).toEqual(['linux/amd64: app/web/index.html does not name the release 1.2.3']);
  });

  it('wants the one meta element of the release in the head: markup in a comment, a script, a textarea or an attribute is not an element, and a second or a stray mark fails', () => {
    const page = (html: string): Entry[] => [{ name: 'app/web/index.html', body: html }];
    const mark = (version: string) => check.releaseMark(version);
    const inHead = (head: string, body = '') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
    const failing: [string, string][] = [
      ['a comment', inHead(`<!-- ${mark('1.2.3')} -->`)],
      ['a script', inHead(`<script>const text = '${mark('1.2.3')}';</script>`)],
      ['a textarea', inHead('', `<textarea>${mark('1.2.3')}</textarea>`)],
      ['an attribute value', inHead('', `<div title='${mark('1.2.3')}'></div>`)],
      ['an element of another name', inHead('<meta-data name="neburyx-release-version" content="1.2.3">')],
      ['a meta element of another name', inHead('<meta name="other" content="1.2.3">')],
      ['two releases', inHead(`${mark('1.2.3')}${mark('1.2.4')}`)],
      ['the same release twice', inHead(`${mark('1.2.3')}${mark('1.2.3')}`)],
      ['a stray second mark in the body', inHead(mark('1.2.3'), mark('1.2.3'))],
      ['the mark in the body only', inHead('', mark('1.2.3'))],
      ['a longer version', inHead(mark('1.2.30'))],
      ['no content', inHead('<meta name="neburyx-release-version">')],
    ];
    for (const [, html] of failing) expect(check.releaseProblems(archive(both({ layers: [page(html)] })), '1.2.3')).toHaveLength(2);
    const passing = [
      mark('1.2.3'),
      '<meta content="1.2.3" name="neburyx-release-version" />',
      "<META NAME='neburyx-release-version' CONTENT='1.2.3'>",
      '<meta name=neburyx-release-version content=1.2.3>',
      `<!-- x -->${mark('1.2.3')}`,
    ];
    for (const head of passing) expect(check.releaseProblems(archive(both({ layers: [page(inHead(head))] })), '1.2.3')).toEqual([]);
  });

  it('keeps the page when a later layer only lists its folder or changes another file', () => {
    expect(check.releaseProblems(archive(both({ layers: [entryPage('1.2.3'), [{ name: 'app/web/', type: '5' }, { name: 'app/web/other.txt', body: 'x' }]] })), '1.2.3')).toEqual([]);
  });

  it('keeps the page when a later layer removes it and writes it again in the same layer', () => {
    const again = [{ name: 'app/web/.wh..wh..opq', body: '' }, { name: 'app/web/index.html', body: PAGE('1.2.3') }];
    expect(check.releaseProblems(archive(both({ layers: [entryPage(undefined), again] })), '1.2.3')).toEqual([]);
  });

  it('reads a path too long for a tar header from its PAX record', () => {
    const deep = `app/${'d'.repeat(60)}/${'e'.repeat(60)}/x.txt`;
    expect([...check.entriesOf(layer([{ name: deep, body: 'x' }, ...entryPage('1.2.3')]))].map((entry) => entry.name)).toEqual([deep, 'app/web', 'app/web/index.html']);
  });

  it('fails for a platform that is missing and for an image with no entry page', () => {
    expect(check.releaseProblems(archive({ 'linux/amd64': { layers: [entryPage('1.2.3')] } }), '1.2.3')).toEqual(['linux/arm64: no image for the platform']);
    expect(check.releaseProblems(archive(both({ layers: [FILES_AROUND] })), '1.2.3')).toEqual(['linux/amd64: the image has no app/web/index.html', 'linux/arm64: the image has no app/web/index.html']);
  });

  it('fails, naming each platform, for a layer it cannot read', () => {
    const folder = archive(both({ layers: [entryPage('1.2.3')], compression: 'gzip' }));
    for (const name of readdirSync(join(folder, 'blobs/sha256'))) {
      const bytes = readFileSync(join(folder, 'blobs/sha256', name));
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) writeFileSync(join(folder, 'blobs/sha256', name), bytes.subarray(0, bytes.length - 12));
    }
    const problems = check.releaseProblems(folder, '1.2.3');
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^linux\/amd64: the image cannot be read \(/u);
    expect(problems[1]).toMatch(/^linux\/arm64: the image cannot be read \(/u);
  });
});

describe('the command of the release version check', () => {
  const run = (...args: string[]) => spawnSync('node', [SCRIPT, ...args], { encoding: 'utf8' });

  it('exits 0 for an image that names the release, and 1 with the problems on stderr for one that does not', () => {
    expect(run(archive(both({ layers: [entryPage('1.2.3')] })), '1.2.3').status).toBe(0);
    const failed = run(archive({ 'linux/amd64': { layers: [entryPage('1.2.3')] }, 'linux/arm64': { layers: [entryPage(undefined)] } }), '1.2.3');
    expect(failed.status).toBe(1);
    expect(failed.stderr).toBe('linux/arm64: app/web/index.html does not name the release 1.2.3\n');
  });

  it('exits 2 with the usage when it is not given the folder and the version', () => {
    expect(run().status).toBe(2);
    expect(run().stderr).toContain('usage:');
  });
});

describe('the meta tag the version check looks for', () => {
  it('is the one the web build writes', () => {
    expect(check.releaseMark('1.2.3')).toBe('<meta name="neburyx-release-version" content="1.2.3">');
    expect(readFileSync(join(repoRoot, 'apps/web/src/help/release-version.ts'), 'utf8')).toContain("RELEASE_MARK_NAME = 'neburyx-release-version'");
  });
});
