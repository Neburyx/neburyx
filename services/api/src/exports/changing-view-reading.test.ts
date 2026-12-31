import { AsyncLocalStorage } from 'node:async_hooks';
import { communityDecision, investigationResponseSchema, type InvestigationResponse, type TableExportRequest, type ExportRequest } from '@neburyx/contracts';
import { describe, expect, it, onTestFinished } from 'vitest';
import { AppError } from '../errors.js';
import { createCaptureReader, sourceDatabaseOf } from '../graph/capture-reader.js';
import { createCoverageService } from '../graph/coverage-service.js';
import { createElementsReader } from '../graph/elements-reader.js';
import { createReadRefsService } from '../graph/read-refs-service.js';
import { createSourceAccess } from '../investigations/source-access.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Seams } from '../seams/seams.js';
import { NO_DEGREE_VERDICTS } from '../source-test/usability.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { el, startExportRig } from '../testing/export-rig.js';
import { createExportService } from './export-service.js';
import { createShownReader, DEFAULT_SHOWN_LIMITS } from './shown-reader.js';

/** What the decision on the source says; the person's own decision masks nothing, so the masking floor leaves a request as it was sent. */
interface Seen {
  readonly masks: boolean;
  readonly hides?: readonly string[];
  /** The person's grants counter, which the versions of the decisions name; absent, the Community version. */
  readonly version?: number;
}
const OPEN: Seen = { masks: false };
const MASKED: Seen = { masks: true };
const GADGETS_HIDDEN: Seen = { masks: false, hides: ['gadget'] };

const declaredTypesOf = () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['MADE_FROM']) });
const WIDGETS = ['W-1', 'W-2', 'W-3'];
const VIEW = WIDGETS.map((id) => el('widget', id));
const logger = { warn: () => undefined };
const audit = { record: () => Promise.resolve() };

/** The services of an export over the rig's gate, reading two entities a call, so a view of three is read in two. The decision turns at the given question and stays turned, or is another for one call of the reading alone. */
async function started() {
  let asked = 0;
  let turn = { at: Number.POSITIVE_INFINITY, before: OPEN, after: OPEN };
  // the calls a reading makes, of references and of coverage, counted, and the one the decision is another for while it runs
  const calling = new AsyncLocalStorage<number>();
  let calls = 0;
  let during: number | undefined;
  const counted = <T>(call: () => Promise<T>): Promise<T> => calling.run((calls += 1), call);
  const seenAt = (question: number): Seen => (question >= turn.at || (during !== undefined && calling.getStore() === during) ? turn.after : turn.before);
  const personVersion = ({ version }: Seen): Readonly<{ policyVersion?: string }> => (version === undefined ? {} : { policyVersion: `investigator.g${String(version)}` });
  const policy: Seams['policy'] = {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    // the decision on the person comes first of the two, so it answers for the question that follows
    decidePerson: () => Promise.resolve({ ...communityDecision(), maskSensitive: false, ...personVersion(seenAt(asked + 1)) }),
    decideSource: () => {
      const seen = seenAt((asked += 1));
      const version = seen.version === undefined ? {} : { sensitiveGrant: false, mayReveal: false, policyVersion: `investigator.g${String(seen.version)}.s0.m${seen.masks ? 1 : 0}` };
      return Promise.resolve({ ...communityDecision(), maskSensitive: seen.masks, restrictedEntityTypes: [...(seen.hides ?? [])], ...version });
    },
  };
  const rig = await startExportRig({ policy, gatePolicy: policy, declaredTypesOf, widgets: WIDGETS, name: (id) => `Name of ${id}` });
  onTestFinished(() => rig.stop());
  const access = createSourceAccess({ durableAudit: communitySeams().audit, mapping: rig.mapping, seams: { policy, audit: communitySeams().audit }, declaredTypesOf, logger });
  const readRefs = createReadRefsService({ gate: rig.gate, access, audit, logger });
  const coverage = createCoverageService({ access, verdicts: NO_DEGREE_VERDICTS, audit, logger });
  const shownReader = createShownReader({ access, readRefs: { read: (call) => counted(() => readRefs.read(call)) }, coverage: { coverage: (call) => counted(() => coverage.coverage(call)) }, limits: { ...DEFAULT_SHOWN_LIMITS, batch: 2 } });
  const { id } = await rig.open();
  const stored: InvestigationResponse = investigationResponseSchema.parse((await rig.app.inject({ method: 'GET', url: `/v1/investigations/${id}` })).json());
  const principal = LOCAL_IDENTITY.principal;
  const investigations = { stored: () => Promise.resolve(stored) };
  const exports = createExportService({ retentionDays: () => Promise.resolve(7), store: rig.store, files: rig.files, reader: shownReader, mapping: rig.mapping, access, references: { toStored: (_source, _type, id) => id, entityId: (_source, _type, id) => id, rawValue: () => undefined },
      readRefs: { read: () => Promise.reject(new Error('nothing is downloaded here')) }, policy, declaredTypesOf, audit, refusalAudit: audit, logger });
  const turning = (at: number, before: Seen, after: Seen): void => {
    asked = 0;
    calls = 0;
    during = undefined;
    turn = { at, before, after };
  };
  const changingFor = (call: number, before: Seen, after: Seen): void => {
    turning(Number.POSITIVE_INFINITY, before, after);
    during = call;
  };
  const starting = (before: Seen): void => {
    turn = { at: Number.POSITIVE_INFINITY, before, after: before };
  };
  return { rig, id, access, principal, investigations, shownReader, exports, turning, changingFor, starting, asked: () => asked, calls: () => calls };
}

type Started = Awaited<ReturnType<typeof started>>;

/** What a reading came to: the text it holds, or the reason it was refused with. */
type Outcome = { readonly text: string } | { readonly refused: string };

const refusalOf = (error: unknown): Outcome => {
  if (!(error instanceof AppError) || error.code !== 'CONFLICT') throw error;
  return { refused: (error.details as { readonly reason: string }).reason };
};

async function exported(app: Started, request: ExportRequest | TableExportRequest): Promise<Outcome> {
  const made = app.rig.store.exports.rows.length;
  try {
    await app.exports.create({ traceId: 't', principal: app.principal, investigationId: app.id, request });
  } catch (error) {
    // a refused export keeps nothing
    expect(app.rig.store.exports.rows).toHaveLength(made);
    return refusalOf(error);
  }
  const row = app.rig.store.exports.rows.at(-1);
  const text = (await app.rig.files.read(row?.storageKey ?? ''))?.toString('utf8') ?? '';
  // a file kept as masked holds no value unmasked, and one that holds none unmasked is kept as masked
  expect(row?.masked).toBe(!text.includes('Name of W-'));
  return { text };
}

const refs = { entities: VIEW, edges: [], aggregates: [], derived: [] };

/** Each kind of reading, the decision on the source the plan of each is its question, and what a change refuses it with. */
const READINGS: readonly { readonly name: string; readonly plan: number; readonly reason: string; read(app: Started): Promise<Outcome> }[] = [
  { name: 'an export of a view', plan: 1, reason: 'read-access-changed', read: (app) => exported(app, { kind: 'view', format: 'json', ...refs }) },
  { name: 'an export of a table', plan: 1, reason: 'read-access-changed', read: (app) => exported(app, { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['property:widgetId', 'property:ownerName'], rows: VIEW }) },
  {
    name: 'an evidence capture',
    plan: 1,
    reason: 'pack-binding-changed',
    read: async (app) => {
      const capture = createCaptureReader({ shownReader: app.shownReader, investigations: app.investigations, access: app.access, databaseOf: sourceDatabaseOf(app.rig.mapping.sources), clock: Date.now, sourceIdentityHash: () => app.rig.store.investigations[0]?.sourceIdentityHash ?? '', principal: app.principal, traceId: 't', signal: new AbortController().signal });
      try {
        const { reading } = await capture({ investigationId: app.id, sourceId: 'demo', mask: false }, refs);
        return { text: JSON.stringify(reading.nodes) };
      } catch (error) {
        return refusalOf(error);
      }
    },
  },
  {
    name: 'a reading of the elements of a view',
    plan: 1,
    reason: 'read-access-changed',
    read: async (app) => {
      const read = createElementsReader({ mapping: app.rig.mapping, shownReader: app.shownReader, investigations: app.investigations, access: app.access, principal: app.principal, traceId: 't', signal: new AbortController().signal });
      try {
        const reading = await read({ investigationId: app.id, sourceId: 'demo', mask: false }, refs);
        return { text: JSON.stringify(reading.nodes) };
      } catch (error) {
        return refusalOf(error);
      }
    },
  },
];

describe.each([
  ['masking begins', OPEN, MASKED],
  ['masking ends', MASKED, OPEN],
  ['a type becomes hidden', OPEN, GADGETS_HIDDEN],
])('a reading of several calls while %s', (_name, before, after) => {
  it.each(READINGS)('is refused once the decision turns after its plan, and never holds two maskings: $name', async ({ plan, reason, read }) => {
    const app = await started();
    app.turning(Number.POSITIVE_INFINITY, before, after);
    const calls = app.rig.executor.calls.length;
    await expect(read(app)).resolves.toHaveProperty('text');
    expect(app.rig.executor.calls.slice(calls).filter((call) => call.templateId === 'entity-load-many')).toHaveLength(2);
    const questions = app.asked();
    for (let question = plan + 1; question <= questions; question += 1) {
      app.turning(question, before, after);
      expect(await read(app), `question ${String(question)}`).toEqual({ refused: reason });
    }
  });

  it.each(READINGS)('is refused when the decision is another for one of its calls alone: $name', async ({ reason, read }) => {
    const app = await started();
    app.turning(Number.POSITIVE_INFINITY, before, after);
    await expect(read(app)).resolves.toHaveProperty('text');
    // two batches of references and at least one chunk of coverage
    const made = app.calls();
    expect(made).toBeGreaterThanOrEqual(3);
    for (let call = 1; call <= made; call += 1) {
      app.changingFor(call, before, after);
      expect(await read(app), `call ${String(call)}`).toEqual({ refused: reason });
    }
  });

  it.each(READINGS)('is the later decision\'s when it turns before the plan: $name', async ({ read }) => {
    const app = await started();
    app.turning(1, before, after);
    const whole = await read(app);
    if ('text' in whole) expect(whole.text.includes('Name of W-')).toBe(!after.masks);
  });
});

describe('a file or a capture while what may be seen changes after its plan', () => {
  const refusedAfter = async ({ plan, reason, read }: (typeof READINGS)[number], after: Seen) => {
    const app = await started();
    app.turning(Number.POSITIVE_INFINITY, OPEN, after);
    await expect(read(app)).resolves.toHaveProperty('text');
    app.turning(plan + 1, OPEN, after);
    expect(await read(app), 'the answer of a reading planned before the change').toEqual({ refused: reason });
  };

  it.each(READINGS)('is refused once masking begins: $name', async (reading) => {
    await refusedAfter(reading, MASKED);
  });

  it.each(READINGS)('is refused once a type becomes hidden: $name', async (reading) => {
    await refusedAfter(reading, GADGETS_HIDDEN);
  });
});

describe('an export of a person the source masks and the masking floor does not', () => {
  const requests: readonly (readonly [string, ExportRequest | TableExportRequest])[] = [
    ['view', { kind: 'view', format: 'json', entities: [], edges: [], aggregates: [], derived: [] }],
    // a gadget has no property the mapping masks
    ['table', { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['property:gadgetId'], rows: [el('gadget', 'GT-1')] }],
  ];

  it.each(requests)('of a %s is kept as masked and says so, though it holds no property to mask', async (_kind, request) => {
    const app = await started();
    app.turning(1, OPEN, MASKED);
    await app.exports.create({ traceId: 't', principal: app.principal, investigationId: app.id, request });
    const row = app.rig.store.exports.rows.at(-1);
    expect(row?.masked).toBe(true);
    expect((await app.rig.files.read(row?.storageKey ?? ''))?.toString('utf8')).toContain('masking: on · 0 fields masked');
  });
});

const FIRST_VERSION: Seen = { masks: false, version: 1 };
const NEXT_VERSION: Seen = { masks: false, version: 2 };

describe('a file or a capture while the version moves under the same view', () => {
  // what is kept names a version, so each read of it is made under that one
  it.each(READINGS)('is refused once the version has moved after its plan, or for one call alone: $name', async ({ plan, reason, read }) => {
    const app = await started();
    app.turning(Number.POSITIVE_INFINITY, FIRST_VERSION, NEXT_VERSION);
    await expect(read(app)).resolves.toHaveProperty('text');
    const questions = app.asked();
    const made = app.calls();
    for (let question = plan + 1; question <= questions; question += 1) {
      app.turning(question, FIRST_VERSION, NEXT_VERSION);
      expect(await read(app), `question ${String(question)}`).toEqual({ refused: reason });
    }
    for (let call = 1; call <= made; call += 1) {
      app.changingFor(call, FIRST_VERSION, NEXT_VERSION);
      expect(await read(app), `call ${String(call)}`).toEqual({ refused: reason });
    }
  });

  it.each(READINGS.filter((reading) => reading.name.startsWith('an export')))('keeps the version it was planned from: $name', async ({ read }) => {
    const app = await started();
    app.turning(1, FIRST_VERSION, NEXT_VERSION);
    await expect(read(app)).resolves.toHaveProperty('text');
    expect(app.rig.store.exports.rows.at(-1)?.policyVersion).toBe('investigator.g2.s0.m0');
  });
});
