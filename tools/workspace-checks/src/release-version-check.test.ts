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

function header(name: string, type: string, size: number): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100);
  block.write('0000644\0', 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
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
function layer(entries: readonly Entry[]): Buffer {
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
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

const PAGE = (version: string | undefined) => `<html><head>${version === undefined ? '' : check.releaseMark(version)}</head></html>`;
const entryPage = (version: string | undefined): Entry[] => [{ name: 'app/web/', type: '5' }, { name: 'app/web/index.html', body: PAGE(version) }];

type Compression = 'none' | 'gzip' | 'zstd';
interface Image {
  readonly layers: readonly (readonly Entry[])[];
  readonly compression?: Compression;
}

function digestOf(bytes: Buffer): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/** An unpacked OCI archive of one index with the given images by platform, and an attestation manifest that names none. */
function archive(images: Readonly<Record<string, Image>>): string {
  const folder = mkdtempSync(join(tmpdir(), 'release-version-'));
  made.push(folder);
  mkdirSync(join(folder, 'blobs/sha256'), { recursive: true });
  const put = (bytes: Buffer): string => {
    const digest = digestOf(bytes);
    writeFileSync(join(folder, 'blobs', digest.replace(':', '/')), bytes);
    return digest;
  };
  const manifests = Object.entries(images).map(([platform, image]) => {
    const [os, architecture] = platform.split('/');
    const layers = image.layers.map((entries) => {
      const tar = layer(entries);
      const bytes = image.compression === 'gzip' ? gzipSync(tar) : image.compression === 'zstd' ? zstdCompressSync(tar) : tar;
      return { mediaType: 'application/vnd.oci.image.layer.v1.tar', digest: put(bytes), size: bytes.length };
    });
    const manifest = Buffer.from(JSON.stringify({ schemaVersion: 2, layers }));
    return { mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: put(manifest), size: manifest.length, platform: { os, architecture } };
  });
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
