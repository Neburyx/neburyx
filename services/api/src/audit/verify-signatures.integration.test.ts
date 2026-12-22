import { generateKeyPairSync } from 'node:crypto';
import { AuditVerifyError, verifyAuditRange, type AuditVerification } from '@neburyx/ee-audit';
import { createLocalSigner } from '@neburyx/ee-evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { sealerPool } from '../testing/seal-fixtures.js';
import { asOwner, recordingPool, sealedTrail } from '../testing/verify-fixtures.js';

function makeSigner() {
  const pair = generateKeyPairSync('ed25519');
  return createLocalSigner(pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
}

const signer = makeSigner();
const otherSigner = makeSigner();

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

async function verify(database: TestDatabase, publicKeys: readonly string[], seen: string[] = []): Promise<AuditVerification> {
  const pool = sealerPool(database);
  try {
    return await verifyAuditRange(recordingPool(pool, seen), { publicKeys });
  } finally {
    await pool.end();
  }
}

function describeFindings(result: AuditVerification): readonly unknown[] {
  if (result.outcome !== 'findings') throw new Error(`expected findings, got ${result.outcome}`);
  return result.findings.map((finding) => [finding.code, finding.seq]);
}

const sign = (hash: Buffer): Promise<Uint8Array> => signer.sign(hash);

describe('the signatures of the seals', () => {
  it('are checked with one public key: ok, and the result says signatures were checked', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4, { sign });
    expect(await verify(database, [signer.publicKeyPem])).toMatchObject({ outcome: 'ok', sealsChecked: 4, signaturesChecked: true });
  });

  it('are not checked when no key is given, and the result says so', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4, { sign });
    expect(await verify(database, [])).toMatchObject({ outcome: 'ok', signaturesChecked: false });
  });

  it('are valid when any one of several keys made them, as after a key was replaced', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4, { sign });
    expect(await verify(database, [otherSigner.publicKeyPem, signer.publicKeyPem])).toMatchObject({ outcome: 'ok', signaturesChecked: true });
  });

  it('are invalid when no given key made them', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4, { sign });
    expect(describeFindings(await verify(database, [otherSigner.publicKeyPem]))).toEqual([['signature-invalid', 1n]]);
  });

  it('are missing, with keys given, on a seal that has none', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4, { sign });
    await asOwner(database, 'UPDATE audit_seals SET signature = NULL WHERE seq = 3');
    expect(describeFindings(await verify(database, [signer.publicKeyPem]))).toEqual([['signature-missing', 3n]]);
    expect(await verify(database, [])).toMatchObject({ outcome: 'ok' });
  });

  it('are invalid when a signature was taken from another seal', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4, { sign });
    await asOwner(database, 'UPDATE audit_seals SET signature = (SELECT signature FROM audit_seals WHERE seq = 1) WHERE seq = 2');
    expect(describeFindings(await verify(database, [signer.publicKeyPem]))).toEqual([['signature-invalid', 2n]]);
  });

  it('give a changed seal only the chain finding, and a changed event only the events finding, since the stored hash and signature still agree', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4, { sign });
    await asOwner(database, `UPDATE audit_events SET action = 'changed' WHERE at >= $1::timestamptz AND at < $2::timestamptz`, ['2026-03-01T00:05:00Z', '2026-03-01T00:10:00Z']);
    expect(describeFindings(await verify(database, [signer.publicKeyPem]))).toEqual([['events-changed', 2n]]);
  });

  it('refuse the check, before any seal is read, when a key cannot be used or there are too many', async () => {
    const { database } = await sealedTrail(postgres, [0], 2, { sign });
    const seen: string[] = [];
    const notAKey = await verify(database, ['not a key'], seen).catch((error: unknown) => error);
    expect(notAKey).toBeInstanceOf(AuditVerifyError);
    expect((notAKey as AuditVerifyError).code).toBe('KEY_INVALID');
    expect(seen.some((text) => text.includes('audit_seals'))).toBe(false);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(await verify(database, [rsa]).catch((error: unknown) => (error as AuditVerifyError).code)).toBe('KEY_INVALID');
    const many = Array.from({ length: 17 }, () => signer.publicKeyPem);
    expect(await verify(database, many).catch((error: unknown) => (error as AuditVerifyError).code)).toBe('KEY_INVALID');
    expect(String((notAKey as Error).message)).not.toContain('not a key');
  });
});
