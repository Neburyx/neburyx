import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GENESIS_PREV_SEAL_HASH, eventsHash, sealHash, serializeEvent, type SealableEvent } from './seal-hash.js';

const DOCS = fileURLToPath(new URL('../../../docs', import.meta.url));
const PAGE = readFileSync(join(DOCS, 'audit-storage.md'), 'utf8');
const PREFIX = '0192f000-0000-7000-8000-';

const first: SealableEvent = {
  id: `${PREFIX}000000000001`,
  at: '2026-12-15T10:00:00.123456Z',
  actorId: `${PREFIX}00000000ffff`,
  actorRole: 'investigator',
  action: 'graph.expand',
  result: 'success',
  sourceId: 'alpha',
  investigationId: `${PREFIX}0000000000a1`,
  resourceType: 'entity',
  resourceRef: 'ref-1',
  traceId: 'trace-1',
  detail: '{"count": 1}',
};
const second: SealableEvent = { ...first, id: `${PREFIX}000000000002`, at: '2026-12-15T10:00:00.123457Z', actorRole: 'system', action: 'audit.read', result: 'denied', sourceId: null, investigationId: null, resourceType: null, resourceRef: null, traceId: 'trace-2', detail: null };

describe('the worked example of the seal format in docs/audit-storage.md', () => {
  const lines = [serializeEvent(first), serializeEvent(second)];
  const events = eventsHash(lines);
  const seal = sealHash({ prevSealHash: GENESIS_PREV_SEAL_HASH, seq: 1n, windowStartMicros: 1797328800000000n, windowEndMicros: 1797329100000000n, eventCount: 2, eventsHash: events });

  it('holds the two lines that the code serializes, the events hash and the seal hash that it computes', () => {
    for (const line of lines) {
      expect(PAGE).toContain(line);
    }
    expect(PAGE).toContain(events.toString('hex'));
    expect(PAGE).toContain(seal.toString('hex'));
    expect(PAGE).toContain('1797328800000000');
    expect(PAGE).toContain('1797329100000000');
  });

  it('gives the hash of nothing for a window with no event', () => {
    expect(PAGE).toContain(eventsHash([]).toString('hex'));
  });
});

describe('what the pages say about seals', () => {
  it('no longer says that nothing writes the seals or that a seal is a later feature', () => {
    for (const name of readdirSync(DOCS).filter((file) => file.endsWith('.md'))) {
      const text = readFileSync(join(DOCS, name), 'utf8');
      expect(text, name).not.toMatch(/Nothing writes it yet/);
      expect(text, name).not.toMatch(/how a later seal will/);
      expect(text, name).not.toMatch(/audit_seals`[^|\n]*\[Later\]/);
    }
  });

  it('says that seals run only with a sign-in mode, which key signs them, that a seal holds no key id, the level of the log line and that verify-audit is the check of the chain', () => {
    expect(PAGE).toMatch(/only when a sign-in mode is set/);
    expect(PAGE).toContain('NEBURYX_EVIDENCE_SIGNING_KEY_FILE');
    expect(PAGE).toMatch(/holds no key id/);
    expect(PAGE).toMatch(/level `info`/);
    expect(PAGE).toContain('`neburyx verify-audit`');
  });
});
