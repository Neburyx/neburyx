import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runVerifyPackCommand, VERIFY_PACK_USAGE, type ReadFile } from './verify-pack-command.js';
import { buildSigned, input, joinChunks, testPrivateKeyPem, testPublicKeyPem, withEntry, entriesOfBuilt, zipEntries } from './testing/pack-fixtures.js';

const CANARY = 'CANARY-KEY-TEXT-9f3a';
const rsaPublicPem = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();

let folder = '';
const at = (name: string) => join(folder, name);
const run = async (args: readonly string[], read?: ReadFile) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runVerifyPackCommand(args, { stdout: { write: (text) => out.push(text) }, stderr: { write: (text) => err.push(text) } }, read);
  return { code, out: out.join(''), err: err.join('') };
};

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'verify-pack-'));
  const pack = await buildSigned(input());
  const entries = entriesOfBuilt(pack);
  await writeFile(at('pack.zip'), joinChunks(pack.chunks));
  await writeFile(at('changed.zip'), zipEntries(withEntry(entries, 'elements.jsonl', 'changed\n')));
  const damaged = Buffer.from(joinChunks(pack.chunks));
  const packIdAt = damaged.indexOf(Buffer.from('"packId"'));
  damaged[packIdAt + 3] = damaged[packIdAt + 3] === 0x78 ? 0x79 : 0x78;
  await writeFile(at('damaged.zip'), damaged);
  await writeFile(at('truncated.zip'), joinChunks(pack.chunks).subarray(0, 100));
  await writeFile(at('not-a-zip.zip'), 'plain text');
  await writeFile(at('key.pem'), testPublicKeyPem);
  await writeFile(at('private.pem'), testPrivateKeyPem);
  await writeFile(at('junk.pem'), CANARY);
  await writeFile(at('rsa.pem'), rsaPublicPem);
  await mkdir(at('folder'));
});

afterAll(async () => rm(folder, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

describe('verify-pack', () => {
  it('passes an untouched pack, names what it holds and exits 0', async () => {
    const { code, out, err } = await run([at('pack.zip'), '--public-key', at('key.pem')]);
    expect(code).toBe(0);
    expect(err).toBe('');
    expect(out).toMatch(/^PASS\n/);
    for (const line of ['pack hash: ', 'pack id: "pack-1"', 'captured at: "2026-12-09T10:00:00Z"', 'signing key id: ', 'capture: complete, 0 evidence references unavailable', 'view image: absent', 'Not a legal archive.']) expect(out).toContain(line);
  });

  it('takes the key flag first as well', async () => {
    expect((await run(['--public-key', at('key.pem'), at('pack.zip')])).code).toBe(0);
  });

  it('fails a damaged pack with one line for each finding, quoted names, and never says it passed', async () => {
    const { code, out } = await run([at('changed.zip'), '--public-key', at('key.pem')]);
    expect(code).toBe(1);
    expect(out).toBe('FAIL\n  file-changed: "elements.jsonl" does not match its checksum in SHA256SUMS\n');
    expect(out).not.toContain('PASS');
  });

  it('fails a zip whose entry does not match its header', async () => {
    const { code, out } = await run([at('damaged.zip'), '--public-key', at('key.pem')]);
    expect(code).toBe(1);
    expect(out).toContain('entry-damaged');
  });

  it.each([
    ['a missing pack', () => [at('absent.zip'), '--public-key', at('key.pem')], /pack file cannot be read/],
    ['a folder for a pack', () => [at('folder'), '--public-key', at('key.pem')], /pack file cannot be read/],
    ['a missing key file', () => [at('pack.zip'), '--public-key', at('absent.pem')], /public key file cannot be read/],
    ['a private key', () => [at('pack.zip'), '--public-key', at('private.pem')], /does not hold an Ed25519 public key/],
    ['text that is not a key', () => [at('pack.zip'), '--public-key', at('junk.pem')], /does not hold an Ed25519 public key/],
    ['a key of another type', () => [at('pack.zip'), '--public-key', at('rsa.pem')], /does not hold an Ed25519 public key/],
    ['bytes that are not a zip', () => [at('not-a-zip.zip'), '--public-key', at('key.pem')], /not a pack zip/],
    ['a truncated zip', () => [at('truncated.zip'), '--public-key', at('key.pem')], /not a pack zip/],
  ])('says which input could not be read, for %s, and exits 2', async (_name, args, message) => {
    const { code, out, err } = await run(args());
    expect(code).toBe(2);
    expect(out).toBe('');
    expect(err).toMatch(message);
  });

  it.each([
    ['no argument', []],
    ['no key', [at('pack.zip')]],
    ['a flag with no value', [at('pack.zip'), '--public-key']],
    ['an unknown flag', [at('pack.zip'), '--key', at('key.pem')]],
    ['a repeated flag', ['--public-key', at('key.pem'), '--public-key', at('key.pem')]],
    ['an extra argument', [at('pack.zip'), '--public-key', at('key.pem'), 'more']],
  ])('prints the usage and reads no file for %s', async (_name, args) => {
    const read = vi.fn<ReadFile>();
    const { code, err } = await run(args, read);
    expect(code).toBe(2);
    expect(err).toBe(VERIFY_PACK_USAGE);
    expect(read).not.toHaveBeenCalled();
  });

  it('reads only the two files it was given, opens no connection and writes only its output', async () => {
    const connect = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(() => {
      throw new Error('a connection was opened');
    });
    const seen: string[] = [];
    const read: ReadFile = (path) => {
      seen.push(path);
      return Promise.resolve(Buffer.from(path.endsWith('.pem') ? testPublicKeyPem : joinChunks([])));
    };
    await run([at('pack.zip'), '--public-key', at('key.pem')], read);
    expect(seen.sort()).toEqual([at('key.pem'), at('pack.zip')].sort());
    expect(connect).not.toHaveBeenCalled();
  });

  it('prints no part of the key text, whichever file stands for the key', async () => {
    for (const key of ['private.pem', 'junk.pem', 'rsa.pem']) {
      const { out, err } = await run([at('pack.zip'), '--public-key', at(key)]);
      expect(`${out}${err}`).not.toContain(CANARY);
      for (const line of testPrivateKeyPem.split('\n').filter((text) => text !== '' && !text.startsWith('-----'))) expect(`${out}${err}`).not.toContain(line);
    }
  });
});
