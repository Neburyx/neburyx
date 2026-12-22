import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadSignatureSettings } from './retention-signatures.js';

const pair = generateKeyPairSync('ed25519');
const PUBLIC = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const PRIVATE = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const RSA = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
const FILES: Readonly<Record<string, string>> = { '/keys/old.pem': PUBLIC, '/keys/private.pem': PRIVATE, '/keys/rsa.pem': RSA, '/keys/text.pem': 'not a key' };
const NOW = new Date('2026-12-22T23:59:00Z');
const read = (path: string): Promise<Uint8Array> => {
  const found = FILES[path];
  return found === undefined ? Promise.reject(new Error('no such file')) : Promise.resolve(Buffer.from(found));
};
const load = (env: Readonly<Record<string, string>>) => loadSignatureSettings(env, read, NOW);
const KEYS = 'NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES';
const FROM = 'NEBURYX_AUDIT_SIGNED_FROM';

describe('the settings for the signatures of old seals', () => {
  it('are none when they are absent or empty', async () => {
    const absent: Readonly<Record<string, string>>[] = [{}, { [KEYS]: '', [FROM]: '' }];
    for (const env of absent) expect(await load(env)).toEqual({ ok: true, value: { earlierKeys: [] } });
  });

  it('take up to 15 earlier public keys and a day up to today', async () => {
    expect(await load({ [KEYS]: Array.from({ length: 15 }, () => ' /keys/old.pem').join(','), [FROM]: '2026-12-22' })).toEqual({
      ok: true,
      value: { earlierKeys: Array.from({ length: 15 }, () => PUBLIC), signedFromMicros: BigInt(Date.parse('2026-12-22T00:00:00Z')) * 1000n },
    });
  });

  it.each(['/keys/missing.pem', '/keys/private.pem', '/keys/rsa.pem', '/keys/text.pem', 'keys/old.pem', ''])('refuse a file that is no earlier public key (%j), by its place and not its path', async (path) => {
    const found = await load({ [KEYS]: `/keys/old.pem,${path}` });
    expect(found).toEqual({ ok: false, problems: [`${KEYS}: file 2 is not an Ed25519 public key in PEM form that can be read by an absolute path`] });
  });

  it('refuse a sixteenth file', async () => {
    expect(await load({ [KEYS]: Array.from({ length: 16 }, () => '/keys/old.pem').join(',') })).toEqual({ ok: false, problems: [`${KEYS}: names more than 15 files`] });
  });

  it.each(['2026-12-23', '2027-01-01', '2026-02-30', '2026-13-01', '2026-1-05', '2026-12-22T00:00:00Z', '20261222', 'today', '0000-01-01'])('refuse the date %j', async (value) => {
    expect(await load({ [FROM]: value })).toEqual({ ok: false, problems: [`${FROM}: must be a date as YYYY-MM-DD, in UTC, that is not after today`] });
  });
});
