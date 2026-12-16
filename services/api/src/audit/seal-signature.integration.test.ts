import { generateKeyPairSync } from 'node:crypto';
import { SealerError, sealDueWindows } from '@neburyx/ee-audit';
import { createLocalSigner, verifyPackSignature } from '@neburyx/ee-evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { chainProblems, insertEvents, sealerDatabase, sealerPool, sealsOf, seconds } from '../testing/seal-fixtures.js';

const pair = generateKeyPairSync('ed25519');
const signer = createLocalSigner(pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

async function seal(database: TestDatabase, options: Parameters<typeof sealDueWindows>[1]) {
  const pool = sealerPool(database);
  try {
    return await sealDueWindows(pool, options);
  } finally {
    await pool.end();
  }
}

describe('the signature of a seal', () => {
  it('is left null on every seal when no key is configured', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 1) }, { at: seconds(2, 1) }]);
    await seal(database, { maxWindowsPerRun: 3 });
    const stored = await sealsOf(database);
    expect(stored).toHaveLength(3);
    expect(stored.map((row) => row.signature)).toEqual([null, null, null]);
  });

  it('is a 64-byte Ed25519 signature over the 32 bytes of the seal hash on every seal, and verifies with the public key', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 1) }, { at: seconds(2, 1) }]);
    const run = await seal(database, { maxWindowsPerRun: 3, sign: (hash) => signer.sign(hash) });
    const stored = await sealsOf(database);
    expect(stored).toHaveLength(3);
    for (const row of stored) {
      expect(row.signature).not.toBeNull();
      const signature = Buffer.from(row.signature ?? '', 'hex');
      expect(signature).toHaveLength(64);
      expect(verifyPackSignature(signer.publicKeyPem, Buffer.from(row.seal_hash, 'hex'), signature)).toBe(true);
    }
    expect(run.seals.every((sealed) => sealed.signed)).toBe(true);
    expect(await chainProblems(database)).toEqual([]);
  });

  it('writes no unsigned seal when the signer fails, holds none of the signer text, and signs the missing windows in order at the next run', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 1) }]);
    const failure = await seal(database, {
      maxWindowsPerRun: 3,
      sign: () => Promise.reject(new Error('the signer says: key-secret-text')),
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(SealerError);
    expect((failure as SealerError).code).toBe('SEAL_SIGN_FAILED');
    expect((failure as SealerError).message).not.toContain('secret');
    expect(await sealsOf(database)).toEqual([]);
    await seal(database, { maxWindowsPerRun: 3, sign: (hash) => signer.sign(hash) });
    const stored = await sealsOf(database);
    expect(stored.map((row) => row.seq)).toEqual(['1', '2', '3']);
    expect(stored.every((row) => row.signature !== null)).toBe(true);
  });
});
