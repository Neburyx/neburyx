import { generateKeyPairSync } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { EVIDENCE_SETTING_NAMES } from '@neburyx/contracts';
import { eventsHash, sealHash } from '@neburyx/ee-audit';
import { createLocalSigner } from '@neburyx/ee-evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureFolder, removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { partitionsOf, retained } from '../testing/retention-fixtures.js';
import { asOwner, sealedTrail } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

function keyPair() {
  const pair = generateKeyPairSync('ed25519');
  const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const folder = fixtureFolder({ 'signing.pem': privatePem, 'public.pem': pair.publicKey.export({ type: 'spki', format: 'pem' }).toString() });
  chmodSync(join(folder, 'signing.pem'), 0o600);
  return { privateFile: join(folder, 'signing.pem'), publicFile: join(folder, 'public.pem'), sign: createLocalSigner(privatePem).sign };
}

const current = keyPair();
const other = keyPair();

/** 293 seals: seals 1 and 2 are the last windows of 27 February 2026, 3 to 290 are 28 February, and 291 to 293 are 1 March, which is never sealed to its end. */
async function signedTrail(sign = current.sign): Promise<TestDatabase> {
  const { database } = await sealedTrail(postgres, [-290, -2, 1], 293, { months: ['2026-02-01'], sign });
  return database;
}

interface Settings {
  readonly signedFrom?: string;
  readonly earlier?: string;
}

/** Runs the task with the current signing key and says what became of February: removed, with what its event records, or kept, with the reason. */
async function februaryAfter(database: TestDatabase, settings: Settings = {}): Promise<string> {
  const lines = await retained(database, {
    env: {
      NEBURYX_AUDIT_RETENTION_DAYS: '90',
      [EVIDENCE_SETTING_NAMES.signingKeyFile]: current.privateFile,
      ...(settings.signedFrom === undefined ? {} : { NEBURYX_AUDIT_SIGNED_FROM: settings.signedFrom }),
      ...(settings.earlier === undefined ? {} : { NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES: settings.earlier }),
    },
  });
  const february = lines.filter((line) => line['month'] === '2026-02');
  const kept = february.find((line) => line['event'] === 'audit.partition_kept');
  if (kept !== undefined) {
    expect(await partitionsOf(database)).toContain('audit_events_y2026m02');
    return `kept: ${String(kept['reason'])}`;
  }
  expect(await partitionsOf(database)).not.toContain('audit_events_y2026m02');
  const [event] = await rows(database.ownerUrl, `SELECT detail->'retention'->>'signatures' AS signatures FROM audit_events WHERE action = 'audit.partition.drop'`);
  expect(february.find((line) => line['event'] === 'audit.partition_removing')?.['signatures']).toBe(event?.['signatures']);
  return `removed: ${String(event?.['signatures'])}`;
}

const unsign = (database: TestDatabase, where: string): Promise<void> => asOwner(database, `UPDATE audit_seals SET signature = NULL WHERE ${where}`);
const badly = (database: TestDatabase, where: string): Promise<void> => asOwner(database, `UPDATE audit_seals SET signature = decode(repeat('00', 64), 'hex') WHERE ${where}`);

describe('a month where a signing key is configured and no signing date', () => {
  it('is removed when every seal is signed by the key, and the event says they were checked', async () => {
    expect(await februaryAfter(await signedTrail())).toBe('removed: checked');
  });

  it.each([
    ['the first signature was removed', 'seq = 1', 'kept: signature-missing'],
    ['every signature was removed', 'true', 'kept: signature-missing'],
  ])('is kept when %s', async (_name, where, outcome) => {
    const database = await signedTrail();
    await unsign(database, where);
    expect(await februaryAfter(database)).toBe(outcome);
  });

  it('is kept when a signature is not one the key made', async () => {
    const database = await signedTrail();
    await badly(database, 'seq = 100');
    expect(await februaryAfter(database)).toBe('kept: signature-invalid');
  });

  it('sealed under one of several earlier keys is removed when all of them are named', async () => {
    const database = await signedTrail(other.sign);
    expect(await februaryAfter(database, { earlier: `${keyPair().publicFile},${other.publicFile},${keyPair().publicFile}` })).toBe('removed: checked');
  });

  it('sealed under an earlier key is kept until that public key is named', async () => {
    const database = await signedTrail(other.sign);
    expect(await februaryAfter(database)).toBe('kept: signature-invalid');
    expect(await februaryAfter(database, { earlier: other.publicFile })).toBe('removed: checked');
  });
});

describe('a month with seals from before the signing date', () => {
  it('that spans the date is removed, and the event says the date let seals off', async () => {
    const database = await signedTrail();
    await unsign(database, 'seq <= 2');
    expect(await februaryAfter(database, { signedFrom: '2026-02-28' })).toBe('removed: not-checked-signing-date');
  });

  it('that lies wholly before it is removed when a later seal is signed', async () => {
    const database = await signedTrail();
    await unsign(database, 'seq <= 290');
    expect(await februaryAfter(database, { signedFrom: '2026-03-01' })).toBe('removed: not-checked-signing-date');
  });

  it('is removed when the only signed seal is the last of the trail, with every seal between checked', async () => {
    const database = await signedTrail();
    await unsign(database, 'seq < 293');
    expect(await februaryAfter(database, { signedFrom: '2026-03-02' })).toBe('removed: not-checked-signing-date');
  });

  it('is kept while no signed seal exists', async () => {
    const database = await signedTrail();
    await unsign(database, 'true');
    expect(await februaryAfter(database, { signedFrom: '2026-03-02' })).toBe('kept: no-signed-seal');
  });

  it.each([
    ['unsigned', unsign, 'kept: signature-missing'],
    ['badly signed', badly, 'kept: signature-invalid'],
  ])('is kept when a seal on or after the date is %s', async (_name, spoil, outcome) => {
    const database = await signedTrail();
    await spoil(database, 'seq = 3');
    expect(await februaryAfter(database, { signedFrom: '2026-02-28' })).toBe(outcome);
  });

  it('is kept when a seal between it and the signed one does not match its own hash', async () => {
    const database = await signedTrail();
    await unsign(database, 'seq < 293');
    await asOwner(database, 'UPDATE audit_seals SET event_count = event_count + 1 WHERE seq = 292');
    expect(await februaryAfter(database, { signedFrom: '2026-03-02' })).toBe('kept: seal-changed');
  });

  it('is kept when its seals were rewritten to agree with a removed event, since the signed seal after them does not link', async () => {
    const database = await signedTrail();
    await unsign(database, 'seq <= 290');
    // window -2, seal 289, holds one event: remove it, then write seals 289 and 290 again as a sealer would have without it
    await asOwner(database, `DELETE FROM audit_events WHERE at >= '2026-02-28T23:50:00Z' AND at < '2026-03-01T00:00:00Z'`);
    const [before] = await rows(database.ownerUrl, 'SELECT seal_hash FROM audit_seals WHERE seq = 288');
    // a bytea column is read as a Buffer
    let previous = before?.['seal_hash'] as Buffer;
    for (const seq of [289, 290]) {
      const [window] = await rows(database.ownerUrl, `SELECT (extract(epoch FROM window_start) * 1000000)::bigint::text AS start, (extract(epoch FROM window_end) * 1000000)::bigint::text AS finish FROM audit_seals WHERE seq = $1`, [seq]);
      const events = eventsHash([]);
      const hash = sealHash({ prevSealHash: previous, seq: BigInt(seq), windowStartMicros: BigInt(String(window?.['start'])), windowEndMicros: BigInt(String(window?.['finish'])), eventCount: 0, eventsHash: events });
      await asOwner(database, 'UPDATE audit_seals SET event_count = 0, events_hash = $2, prev_seal_hash = $3, seal_hash = $4 WHERE seq = $1', [seq, events, previous, hash]);
      previous = hash;
    }
    expect(await februaryAfter(database, { signedFrom: '2026-03-01' })).toBe('kept: chain-broken');
  });
});
