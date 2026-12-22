import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAnchorIndex, readAnchorFile, sealDueWindows, verifyAuditRange, type AuditVerification, type VerifyOptions } from '@neburyx/ee-audit';
import { createLocalSigner } from '@neburyx/ee-evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { insertEvents, sealerDatabase, sealerPool, sealsOf, seconds } from '../testing/seal-fixtures.js';
import { asOwner, endOfWindow, forgeSeal, resealFrom, sealAndLog, sealedTrail } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;
const folder = mkdtempSync(join(tmpdir(), 'verify-attacks-'));

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  rmSync(folder, { recursive: true, force: true });
});

function makeSigner() {
  const pair = generateKeyPairSync('ed25519');
  const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { privatePem, signer: createLocalSigner(privatePem) };
}

/** A key file as the application is configured with it, the environment that names it, and the public key that checks what it signs. */
function keyFile(): { env: Record<string, string>; publicPem: string } {
  const { privatePem } = makeSigner();
  const home = join(folder, `keys-${Math.random().toString(16).slice(2)}`);
  mkdirSync(join(home, 'store'), { recursive: true });
  const file = join(home, 'signing.pem');
  writeFileSync(file, privatePem, { mode: 0o600 });
  chmodSync(file, 0o600);
  return {
    env: { NEBURYX_EVIDENCE_SIGNING_KEY_FILE: file, NEBURYX_EVIDENCE_STORE_DIR: join(home, 'store') },
    publicPem: createPublicKey(createPrivateKey(privatePem)).export({ type: 'spki', format: 'pem' }).toString(),
  };
}

const first = makeSigner().signer;
const second = makeSigner().signer;

async function verify(database: TestDatabase, options: VerifyOptions = {}): Promise<AuditVerification> {
  const pool = sealerPool(database);
  try {
    return await verifyAuditRange(pool, options);
  } finally {
    await pool.end();
  }
}

async function indexOf(...logs: readonly (readonly string[])[]) {
  const index = createAnchorIndex();
  for (const lines of logs) {
    const path = join(folder, `${Math.random().toString(16).slice(2)}.log`);
    writeFileSync(path, `${lines.join('\n')}\n`);
    await readAnchorFile(path, index);
  }
  return index;
}

function describeFindings(result: AuditVerification): readonly unknown[] {
  if (result.outcome !== 'findings') throw new Error(`expected findings, got ${result.outcome}`);
  return result.findings.map((finding) => [finding.code, finding.seq]);
}

const isAnchor = (line: string): boolean => (JSON.parse(line) as { event?: unknown }).event === 'audit.seal';

describe('a chain that someone who owns the tables wrote again', () => {
  async function rewritten(): Promise<TestDatabase> {
    const { database } = await sealedTrail(postgres, [0, 1, 2, 3], 5, { sign: (hash) => first.sign(hash) });
    await asOwner(database, 'DELETE FROM audit_events WHERE at >= $1::timestamptz AND at < $2::timestamptz', [seconds(1), seconds(2)]);
    await resealFrom(database, 2);
    return database;
  }

  it('passes with no key and no log: the chain holds together, which is the limit the report states', async () => {
    expect(await verify(await rewritten())).toMatchObject({ outcome: 'ok', signaturesChecked: false, anchorsChecked: false });
  });

  it('is found by the key that signed the first seals, at the first seal that was written again', async () => {
    const database = await rewritten();
    expect(describeFindings(await verify(database, { publicKeys: [first.publicKeyPem] }))).toEqual([['signature-invalid', 2n]]);
  });
});

describe('a seal that the application login added', () => {
  it('has no signature on a trail whose seals are signed, and is found as such, though its chain is right', async () => {
    const { database } = await sealedTrail(postgres, [0], 3, { sign: (hash) => first.sign(hash) });
    await forgeSeal(database, { endsInHours: 0, sealedAtSql: 'now()' });
    expect(await verify(database)).toMatchObject({ outcome: 'ok', sealsChecked: 4 });
    expect(describeFindings(await verify(database, { publicKeys: [first.publicKeyPem] }))).toEqual([['signature-missing', 4n]]);
  });
});

describe('a key that was replaced', () => {
  async function rotated(): Promise<TestDatabase> {
    const { database } = await sealedTrail(postgres, [0, 1, 2, 3, 4], 3, { sign: (hash) => first.sign(hash) });
    const pool = sealerPool(database);
    try {
      await sealDueWindows(pool, { maxWindowsPerRun: 3, sign: (hash) => second.sign(hash) });
    } finally {
      await pool.end();
    }
    return database;
  }

  it('passes with both keys, and with the successor alone from the first seal it signed', async () => {
    const database = await rotated();
    expect(await verify(database, { publicKeys: [first.publicKeyPem, second.publicKeyPem] })).toMatchObject({ outcome: 'ok', sealsChecked: 6, signaturesChecked: true });
    expect(await verify(database, { publicKeys: [second.publicKeyPem], fromMicros: endOfWindow(2) })).toMatchObject({ outcome: 'ok', sealsChecked: 3, firstSeq: 4n });
  });

  it('is signature-invalid at the first seal the successor did not sign, when only it is given from the start', async () => {
    expect(describeFindings(await verify(await rotated(), { publicKeys: [second.publicKeyPem] }))).toEqual([['signature-invalid', 1n]]);
  });
});

describe('a signature whose bytes were changed', () => {
  it('is signature-invalid, and the seal itself still holds', async () => {
    const { database } = await sealedTrail(postgres, [0, 1], 3, { sign: (hash) => first.sign(hash) });
    await asOwner(database, 'UPDATE audit_seals SET signature = set_byte(signature, 5, get_byte(signature, 5) # 1) WHERE seq = 2');
    expect(describeFindings(await verify(database, { publicKeys: [first.publicKeyPem] }))).toEqual([['signature-invalid', 2n]]);
    expect(await verify(database)).toMatchObject({ outcome: 'ok' });
  });
});

describe('the key of the application, as the sealing extension loads it', () => {
  it('signs the seals that the real extension writes, and the check finds them genuine with the matching public key and the logs', async () => {
    const { env, publicPem } = keyFile();
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 3) }, { at: seconds(2, 3) }]);
    const lines = await sealAndLog(database, 4, env);
    expect(await verify(database, { publicKeys: [publicPem], anchors: await indexOf(lines) })).toMatchObject({ outcome: 'ok', sealsChecked: 4, signaturesChecked: true, anchorsChecked: true });
    expect(describeFindings(await verify(database, { publicKeys: [first.publicKeyPem] }))).toEqual([['signature-invalid', 1n]]);
  });
});

describe('a tail that was removed and sealed again by the real sealer', () => {
  async function tail(env: Record<string, string> = {}): Promise<{ database: TestDatabase; original: readonly string[]; replacement: readonly string[] }> {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 3) }, { at: seconds(2, 3) }]);
    const original = await sealAndLog(database, 5, env);
    await asOwner(database, 'DELETE FROM audit_seals WHERE seq IN (4, 5)');
    await insertEvents(database, [{ at: seconds(3, 5) }]);
    const replacement = await sealAndLog(database, 2, env);
    return { database, original: original.filter(isAnchor), replacement: replacement.filter(isAnchor) };
  }

  it('passes with no log, and with a log whose lines for the tail were replaced too: the attacker wrote both', async () => {
    const { database, original, replacement } = await tail();
    const head = original.filter((line) => (JSON.parse(line) as { seq: number }).seq <= 3);
    expect(await verify(database)).toMatchObject({ outcome: 'ok', sealsChecked: 5 });
    expect(await verify(database, { anchors: await indexOf(head, replacement) })).toMatchObject({ outcome: 'ok', anchorsChecked: true });
  });

  it('is anchor-mismatch at the first seal sealed again, with the original lines alone, or both logs in either order', async () => {
    const { database, original, replacement } = await tail();
    expect(describeFindings(await verify(database, { anchors: await indexOf(original) }))).toEqual([['anchor-mismatch', 4n]]);
    expect(describeFindings(await verify(database, { anchors: await indexOf(original, replacement) }))).toEqual([['anchor-mismatch', 4n]]);
    expect(describeFindings(await verify(database, { anchors: await indexOf(replacement, original) }))).toEqual([['anchor-mismatch', 4n]]);
    expect(describeFindings(await verify(database, { anchors: await indexOf([...replacement, ...original].reverse()) }))).toEqual([['anchor-mismatch', 4n]]);
  });

  it('passes with the signing key alone, and is anchor-mismatch with the key and the original log in either order, when the genuine key signed the tail again', async () => {
    const { env, publicPem } = keyFile();
    const { database, original, replacement } = await tail(env);
    expect(await verify(database, { publicKeys: [publicPem] })).toMatchObject({ outcome: 'ok', sealsChecked: 5, signaturesChecked: true });
    expect(describeFindings(await verify(database, { publicKeys: [publicPem], anchors: await indexOf(original) }))).toEqual([['anchor-mismatch', 4n]]);
    expect(describeFindings(await verify(database, { publicKeys: [publicPem], anchors: await indexOf(original, replacement) }))).toEqual([['anchor-mismatch', 4n]]);
    expect(describeFindings(await verify(database, { publicKeys: [publicPem], anchors: await indexOf(replacement, original) }))).toEqual([['anchor-mismatch', 4n]]);
  });
});

describe('a table whose seals were all removed', () => {
  it('is nothing to check without a log, and a seal missing when the log names a seal in the range', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 3) }]);
    const lines = (await sealAndLog(database, 3)).filter(isAnchor);
    await asOwner(database, 'DELETE FROM audit_seals');
    expect(await verify(database)).toEqual({ outcome: 'nothing-to-check', trailHoldsEvents: true });
    expect(describeFindings(await verify(database, { anchors: await indexOf(lines) }))).toEqual([['seal-missing', 1n]]);
    expect(await verify(database, { anchors: await indexOf(lines), fromMicros: endOfWindow(10) })).toEqual({ outcome: 'nothing-to-check', trailHoldsEvents: true });
  });

  it('is a seal missing when a bounded range lost all its seals and the log names one of them, and not otherwise', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 3) }, { at: seconds(4, 3) }]);
    const lines = (await sealAndLog(database, 6)).filter(isAnchor);
    await asOwner(database, 'DELETE FROM audit_seals WHERE seq >= 4 AND seq <= 5');
    const range = { fromMicros: endOfWindow(2), toMicros: endOfWindow(4) };
    expect(describeFindings(await verify(database, { ...range, anchors: await indexOf(lines) }))).toEqual([['seal-missing', 4n]]);
    expect(await verify(database, range)).toEqual({ outcome: 'nothing-to-check', trailHoldsEvents: true });
  });
});

describe('a seal that the log names in the range and the table holds with other bounds', () => {
  it('is a mismatch of that seal, not a seal that is missing', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 3) }]);
    const lines = (await sealAndLog(database, 5)).filter(isAnchor);
    await asOwner(database, `UPDATE audit_seals SET window_end = window_end + interval '1 day' WHERE seq = 5`);
    expect(describeFindings(await verify(database, { toMicros: endOfWindow(4), anchors: await indexOf(lines) }))).toEqual([['anchor-mismatch', 5n]]);
  });
});

describe('a trail that was removed and sealed again from an earlier start by the genuine sealer', () => {
  it('is found in a bounded range by the lines of the original seals, and passes with the lines of the new ones alone', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(3, 3) }, { at: seconds(4, 3) }]);
    // the genuine sealer starts at the first event's window: seals 1 and 2 cover windows 3 and 4, in the logs
    const original = (await sealAndLog(database, 2)).filter(isAnchor);
    await asOwner(database, 'DELETE FROM audit_seals');
    await insertEvents(database, [{ at: seconds(0, 3) }]);
    const replacement = (await sealAndLog(database, 5)).filter(isAnchor);
    const range = { fromMicros: endOfWindow(2), toMicros: endOfWindow(4) };
    expect(await verify(database, { ...range, anchors: await indexOf(replacement) })).toMatchObject({ outcome: 'ok', anchorsChecked: true });
    expect(describeFindings(await verify(database, { ...range, anchors: await indexOf(original, replacement) }))).toEqual([['anchor-mismatch', 1n]]);
    expect(describeFindings(await verify(database, { ...range, anchors: await indexOf(replacement, original) }))).toEqual([['anchor-mismatch', 1n]]);
    // a finding in a selected seal does not come before the lower seal that the logs name
    await insertEvents(database, [{ at: seconds(3, 10) }]);
    expect(describeFindings(await verify(database, { ...range, anchors: await indexOf(original, replacement) }))).toEqual([['anchor-mismatch', 1n]]);
  });
});

describe('a trail whose first seals were removed, checked with log lines that start after the first of them', () => {
  const FROM_THE_START = [{}, { fromMicros: -2_208_988_800_000_000n }];

  it('reports seal 1 as the missing one, from the start of the chain and from before 1970, with seals left and with none left', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 3) }]);
    const lines = (await sealAndLog(database, 5)).filter(isAnchor);
    const fromSeal2 = await indexOf(lines.slice(1));
    await asOwner(database, 'DELETE FROM audit_seals WHERE seq <= 3');
    for (const range of FROM_THE_START) {
      expect(describeFindings(await verify(database, { ...range, anchors: fromSeal2 }))).toEqual([['seal-missing', 1n]]);
    }
    await asOwner(database, 'DELETE FROM audit_seals');
    for (const range of FROM_THE_START) {
      expect(describeFindings(await verify(database, { ...range, anchors: fromSeal2 }))).toEqual([['seal-missing', 1n]]);
    }
  });
});

describe('every finding of the first seal that is affected', () => {
  it('is given together: the chain, the events, the signature and the log', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4, { sign: (hash) => first.sign(hash) });
    const stored = await sealsOf(database);
    await asOwner(database, `UPDATE audit_events SET action = 'graph.other' WHERE at >= $1::timestamptz AND at < $2::timestamptz`, [seconds(1), seconds(2)]);
    await asOwner(database, `UPDATE audit_seals SET prev_seal_hash = set_byte(prev_seal_hash, 0, get_byte(prev_seal_hash, 0) # 1), signature = set_byte(signature, 3, get_byte(signature, 3) # 1) WHERE seq = 2`);
    const lines = stored.map((seal) => JSON.stringify({ event: 'audit.seal', seq: Number(seal.seq), sealHash: seal.seq === '2' ? 'ab'.repeat(32) : seal.seal_hash, windowEnd: seal.window_end }));
    const result = await verify(database, { publicKeys: [first.publicKeyPem], anchors: await indexOf(lines) });
    expect(describeFindings(result)).toEqual([
      ['chain-broken', 2n],
      ['seal-changed', 2n],
      ['events-changed', 2n],
      ['signature-invalid', 2n],
      ['anchor-mismatch', 2n],
    ]);
  });
});
