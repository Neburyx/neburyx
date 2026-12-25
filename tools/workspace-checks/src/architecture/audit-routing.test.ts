import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { AUDIT_INVENTORY_PATH, AUDIT_MIGRATION_ROOTS, AUDIT_ROUTING_SCAN_ROOTS, checkAuditRouting, readInventory } from './audit-routing.js';
import { loadTree } from './tree.js';
import { formatViolations } from './violations.js';

const INVENTORY = [
  '| Event | Result | Path | Written in | Why |',
  '|---|---|---|---|---|',
  '| `graph.expand` | any | queued | `services/api/src/gate/templates/a.ts` | a read |',
  '| `export.create` | success | privileged | `services/api/src/exports/export-service.ts` | privileged |',
].join('\n');

const WRITER = "export const a = { auditAction: 'graph.expand' };";
const EXPORT_WRITER = "const EXPORT_CREATE_AUDIT_ACTION = 'export.create';\nawait deps.audit.record(event, { transaction });";
const base = [
  { path: 'services/api/src/gate/templates/a.ts', text: WRITER },
  { path: 'services/api/src/exports/export-service.ts', text: EXPORT_WRITER },
];
const check = (extra: { path: string; text: string }[] = [], inventory = INVENTORY) => checkAuditRouting([...base, ...extra], inventory);

describe('the audit inventory', () => {
  it('is read as rows of an action, a path and the files that write it', () => {
    expect(readInventory(INVENTORY)).toEqual([
      { action: 'graph.expand', result: 'any', path: 'queued', files: ['services/api/src/gate/templates/a.ts'], why: 'a read' },
      { action: 'export.create', result: 'success', path: 'privileged', files: ['services/api/src/exports/export-service.ts'], why: 'privileged' },
    ]);
  });

  it('is complete for a tree that matches it', () => {
    expect(check()).toEqual([]);
  });
});

describe('where an audit sink or a queue may be built', () => {
  it.each(['createAuditSink', 'createAuditStore', 'createStdoutSink', 'createAuditQueue', 'createEventQueue'])('reports %s built in a route', (name) => {
    expect(check([{ path: 'services/api/src/graph/route.ts', text: `const sink = ${name}(options);` }])).toMatchObject([{ rule: 'audit-routing', file: 'services/api/src/graph/route.ts', line: 1, specifier: name }]);
  });

  it('does not report the audit module, the start-up module or the sink package, nor a test or the test support folder', () => {
    for (const path of ['services/api/src/audit/wiring.ts', 'services/api/src/start.ts', 'services/api/src/audit/store-sink.ts', 'ee/audit/src/sink.ts', 'services/api/src/graph/a.test.ts', 'services/api/src/testing/queued.ts']) {
      expect(check([{ path, text: `const sink = createAuditQueue(options);${path.endsWith('wiring.ts') ? `\n${GOOD_WIRING}` : ''}${path.endsWith('start.ts') ? `\n${GOOD_START}` : ''}` }]), path).toEqual([]);
    }
  });

  it('reports a sink built in the extension, which opens its stores and builds no sink', () => {
    expect(check([{ path: 'ee/ask/src/index.ts', text: 'const audit = createAuditSink(context);' }])).toMatchObject([{ rule: 'audit-routing', file: 'ee/ask/src/index.ts', specifier: 'createAuditSink' }]);
  });
});

describe('a use of the sink the store mounted', () => {
  it.each(['await mounted.sink.record(event);', 'await mountedAudit?.sink.record(event);', 'const alias = mountedAudit.sink;\nawait alias.record(event);', 'hand(mounted.sink);'])('is reported, called or only named: %s', (text) => {
    expect(check([{ path: 'services/api/src/graph/route.ts', text }])).toMatchObject([{ rule: 'audit-routing', specifier: 'mounted.sink' }]);
  });

  it('does not report the wiring, the start-up module or the extension factory, nor a queue handle or an audit handle the application supplies', () => {
    for (const path of ['services/api/src/audit/wiring.ts', 'services/api/src/start.ts']) expect(check([{ path, text: `const sink = mounted.sink;${path.endsWith('wiring.ts') ? `\n${GOOD_WIRING}` : ''}${path.endsWith('start.ts') ? `\n${GOOD_START}` : ''}` }]), path).toEqual([]);
    expect(check([{ path: 'services/api/src/audit/queue.ts', text: 'await entry.sink.record(event);' }])).toEqual([]);
    expect(check([{ path: 'services/api/src/start.ts', text: `void records.sink.record(job);\n${GOOD_START}` }])).toEqual([]);
    expect(check([{ path: 'services/api/src/graph/route.ts', text: 'await deps.audit.record(event); await request.audit.record(event);' }])).toEqual([]);
  });
});

const GOOD_WIRING = 'export function wireAudit() {\n  return {\n    readAudit: { async record(event, options) { await input.store.sink.record(event, options); } },\n    privilegedAudit: input.store.sink,\n  };\n}';
const GOOD_GATE = 'await readAuditOf(deps.seams).record(event);';
const GOOD_START = 'const seams = { ...community, audit: audit.audit, readAudit: audit.readAudit };';
const WIRING_FILE = { path: 'services/api/src/audit/wiring.ts', text: GOOD_WIRING };
const GATE_FILE = { path: 'services/api/src/gate/gate.ts', text: GOOD_GATE };
const START_FILE = { path: 'services/api/src/start.ts', text: GOOD_START };
const READ_PATHS = [WIRING_FILE, GATE_FILE, START_FILE];

describe('the event of a read of a source', () => {
  it('is accepted when the wiring writes it to the built-in store, the gate records through it and the start-up hands it on', () => {
    expect(check(READ_PATHS)).toEqual([]);
  });

  it('is reported when any other file names the member, so no other handle can take its place', () => {
    expect(check([...READ_PATHS, { path: 'services/api/src/graph/route.ts', text: 'const own = seams.readAudit;' }])).toMatchObject([{ file: 'services/api/src/graph/route.ts', specifier: 'readAudit' }]);
  });

  it.each(['readAudit: queue.sink,', 'readAudit: communityAudit,', 'readAudit: { record: () => Promise.resolve() },'])('is reported when the wiring gives the member %s', (member) => {
    const wiring = `export function wireAudit() {\n  return {\n    ${member}\n    privilegedAudit: input.store.sink,\n  };\n}`;
    expect(check([{ path: 'services/api/src/audit/wiring.ts', text: wiring }, GATE_FILE, START_FILE])).toMatchObject([{ file: 'services/api/src/audit/wiring.ts', specifier: 'readAudit' }]);
  });

  it.each(['void input.store.sink.record(event, options);', 'input.store.sink.record(event, options).catch(() => undefined);', 'return;'])('is reported when the member for a read does not await the store: %s', (statement) => {
    const wiring = `export function wireAudit() {\n  return {\n    readAudit: { async record(event, options) { ${statement} } },\n    privilegedAudit: input.store.sink,\n  };\n}`;
    expect(check([{ path: 'services/api/src/audit/wiring.ts', text: wiring }, GATE_FILE, START_FILE])).toMatchObject([{ file: 'services/api/src/audit/wiring.ts', specifier: 'readAudit' }]);
  });

  it('is reported when the gate does not await the event of a read', () => {
    expect(check([WIRING_FILE, { path: 'services/api/src/gate/gate.ts', text: 'void readAuditOf(deps.seams).record(event);' }, START_FILE])).toMatchObject([{ file: 'services/api/src/gate/gate.ts', specifier: 'readAuditOf' }]);
  });

  it('is reported when the gate records through the queued member of the seams, or does not use the read member', () => {
    expect(check([WIRING_FILE, { path: 'services/api/src/gate/gate.ts', text: 'await deps.seams.audit.record(event);' }, START_FILE])).toMatchObject([{ file: 'services/api/src/gate/gate.ts', specifier: 'readAuditOf' }, { file: 'services/api/src/gate/gate.ts', specifier: 'seams.audit' }]);
  });

  it('is reported when the start-up module does not hand on the member the wiring built', () => {
    expect(check([WIRING_FILE, GATE_FILE, { path: 'services/api/src/start.ts', text: 'const seams = { ...community, audit: audit.audit };' }])).toMatchObject([{ file: 'services/api/src/start.ts', specifier: 'readAudit' }]);
  });
});

describe('an event that is in the code and not in the inventory', () => {
  it.each([
    ["const x = { action: 'entity.load' };", 'entity.load'],
    ["const FOO_AUDIT_ACTION = 'edge.load';", 'edge.load'],
    ["  auditAction: 'source.test',", 'source.test'],
  ])('is reported: %s', (text, action) => {
    expect(check([{ path: 'services/api/src/graph/b.ts', text }])).toMatchObject([{ rule: 'audit-routing', file: 'services/api/src/graph/b.ts', specifier: action }]);
  });

  it('is reported when a listed event is written in a file the row does not name', () => {
    expect(check([{ path: 'services/api/src/graph/b.ts', text: "const x = { action: 'graph.expand' };" }])).toMatchObject([{ file: 'services/api/src/graph/b.ts', specifier: 'graph.expand' }]);
  });

  it('is found in the two files that name their actions otherwise', () => {
    expect(check([{ path: 'services/api/src/patterns/pattern-events.ts', text: "export const MAP = { saved: 'pattern.save' };" }])).toMatchObject([{ specifier: 'pattern.save' }]);
    expect(check([{ path: 'services/api/src/investigations/status-change.ts', text: "return 'investigation.close';" }])).toMatchObject([{ specifier: 'investigation.close' }]);
  });

  it('is not found in a test file, a string that is not an event name, or a word with no dot', () => {
    expect(check([{ path: 'services/api/src/graph/b.test.ts', text: "const x = { action: 'entity.load' };" }])).toEqual([]);
    expect(check([{ path: 'services/api/src/graph/b.ts', text: "const x = { action: 'saved' }; const y = { action: 'Not.An.Event' };" }])).toEqual([]);
  });
});

describe('a row of the inventory that has no writer', () => {
  it('is reported when its event is no longer written in the file it names', () => {
    expect(check([], `${INVENTORY}\n| \`gone.event\` | any | queued | \`services/api/src/graph/gone.ts\` | removed |`)).toMatchObject([{ file: AUDIT_INVENTORY_PATH, specifier: 'gone.event' }]);
  });

  it.each(['await deps.audit.record(event);', '// the transaction of the change\nawait deps.audit.record(event, transaction);', 'const transaction = 1;\nawait deps.audit.record(event);'])('is reported for a privileged event whose writer does not pass the transaction on as an option, even when the word is there: %s', (call) => {
    const files = [{ path: 'services/api/src/exports/export-service.ts', text: `const EXPORT_CREATE_AUDIT_ACTION = 'export.create';\n${call}` }];
    expect(checkAuditRouting([base[0] ?? { path: '', text: '' }, ...files], INVENTORY)).toMatchObject([{ file: 'services/api/src/exports/export-service.ts', specifier: 'export.create', reason: expect.stringContaining('transaction') }]);
  });

  it('accepts a privileged writer whose folder holds a file that hands the transaction on', () => {
    const files = [
      { path: 'services/api/src/investigations/status-change.ts', text: "return 'investigation.close';" },
      { path: 'services/api/src/investigations/investigation-service.ts', text: 'await deps.audit.record(event, { transaction });' },
    ];
    const inventory = `${INVENTORY}\n| \`investigation.close\` | success | privileged | \`services/api/src/investigations/status-change.ts\` | status |`;
    expect(checkAuditRouting([...base, ...files], inventory)).toEqual([]);
  });
});

describe('the call that records a privileged event', () => {
  const inventory = INVENTORY;
  const withCalls = (calls: string) => checkAuditRouting([base[0] ?? { path: '', text: '' }, { path: 'services/api/src/exports/export-service.ts', text: `const EXPORT_CREATE_AUDIT_ACTION = 'export.create';\n${calls}` }], inventory);

  it('is reported when it does not pass the transaction as its options, even beside an unrelated object that holds one', () => {
    expect(withCalls('const other = { transaction };\nawait deps.audit.record(event);')).toMatchObject([{ specifier: 'export.create', reason: expect.stringContaining('passes `{ transaction }`') }]);
    expect(withCalls('await seams.audit.record(event); await deps.audit.record(event, { transaction });')).toMatchObject([{ specifier: 'export.create' }]);
  });

  it('is accepted when every call on the audit handle passes it, when a call goes to the queued refusal member, and when it records a failed attempt', () => {
    expect(withCalls('await deps.audit.record(event, { transaction });\nawait deps.refusalAudit.record(refused);\nawait deps.audit.record({ ...event, result: \'failed\' });')).toEqual([]);
    expect(withCalls('await deps.audit.record(event, transaction === undefined ? undefined : { transaction });')).toEqual([]);
  });

  it('needs the queued member for a row about refusals, and reports a refusal row whose writer has no such call', () => {
    const refusal = `${INVENTORY}\n| \`export.create\` | refused | queued | \`services/api/src/exports/export-service.ts\` | a refusal |`;
    const files = [base[0] ?? { path: '', text: '' }, { path: 'services/api/src/exports/export-service.ts', text: EXPORT_WRITER }];
    expect(checkAuditRouting(files, refusal)).toMatchObject([{ specifier: 'export.create', reason: expect.stringContaining('refusalAudit') }]);
    expect(checkAuditRouting([files[0] ?? { path: '', text: '' }, { path: 'services/api/src/exports/export-service.ts', text: `${EXPORT_WRITER}\nawait deps.refusalAudit.record(refused);` }], refusal)).toEqual([]);
  });

  it('does not need the queued member for a refusal that is stored before it is answered', () => {
    const refusal = `${INVENTORY}\n| \`export.create\` | refused | durable | \`services/api/src/exports/export-service.ts\` | a refusal |`;
    const files = [base[0] ?? { path: '', text: '' }, { path: 'services/api/src/exports/export-service.ts', text: EXPORT_WRITER }];
    expect(checkAuditRouting(files, refusal)).toEqual([]);
  });
});

describe('a row of a durable read', () => {
  const PATH = 'services/api/src/patterns/listing.ts';
  const inventory = `${INVENTORY}\n| \`thing.list\` | any | durable | \`${PATH}\` | a read |`;
  const run = (body: string) => checkAuditRouting([...base, { path: PATH, text: `const LIST_AUDIT_ACTION = 'thing.list';\n${body}` }], inventory);

  it.each([
    'await deps.access.requireView({ traceId, auditAction: LIST_AUDIT_ACTION });',
    "await deps.access.requireView({ traceId, auditAction: 'thing.list' });",
    "await deps.audit.record({ action: LIST_AUDIT_ACTION, result: 'denied', traceId });",
    'return access.refuseUnreadable({ traceId, auditAction: LIST_AUDIT_ACTION });',
    'const asked = { traceId, auditAction: LIST_AUDIT_ACTION };\nawait deps.access.refuseNotOwner(asked);',
    'const asked = { traceId, auditAction: LIST_AUDIT_ACTION };\nconst { view } = await deps.access.requireView(asked);\nawait deps.access.noteHidden(asked, view, named);',
    "const call = { traceId, auditAction: LIST_AUDIT_ACTION };\nawait deps.access.requireView({ ...call, rate: 'count' });\nawait deps.access.refuseType(call, view);",
  ])('is reported when its action is only written for a refusal: %s', (body) => {
    expect(run(body)).toMatchObject([{ file: PATH, specifier: 'thing.list', reason: expect.stringContaining('only written for a refusal') }]);
  });

  it('is accepted when the read is recorded, beside the refusal', () => {
    expect(run("await deps.access.requireView({ auditAction: LIST_AUDIT_ACTION });\nawait recordDelivery(sink, { action: LIST_AUDIT_ACTION, result: 'success' });")).toEqual([]);
    expect(run('await storeThreadDelivery(durable, request, LIST_AUDIT_ACTION, scope);')).toEqual([]);
    expect(run('const asked = { traceId, auditAction: LIST_AUDIT_ACTION };\nawait deps.access.requireView(asked);\nawait deps.reader.read(asked);')).toEqual([]);
  });
});

describe('the rows of the extension', () => {
  const DURABLE_PATH = 'ee/ask/src/notes/delivery.ts';
  const QUEUED_PATH = 'ee/ask/src/notes/outcome.ts';
  const rows = (path: string, kind: 'durable' | 'queued', why = 'a reason'): string => `${INVENTORY}\n| \`notes.read\` | any | ${kind} | \`${path}\` | ${why} |`;
  const durableFile = (body: string) => ({ path: DURABLE_PATH, text: `const NOTES_READ_ACTION = 'notes.read';\n${body}` });
  const queuedFile = (body: string) => ({ path: QUEUED_PATH, text: `const NOTES_READ_ACTION = 'notes.read';\n${body}` });
  const run = (file: { path: string; text: string }, inventory: string) => checkAuditRouting([...base, file], inventory);

  it('accepts a durable row written on the durable writer, awaited, and a queued row written on the queued handle with a reason', () => {
    expect(run(durableFile('await writer.record(event);'), rows(DURABLE_PATH, 'durable'))).toEqual([]);
    expect(run(durableFile('return storeThreadDelivery(durable, request, NOTES_READ_ACTION);'), rows(DURABLE_PATH, 'durable'))).toEqual([]);
    expect(run(queuedFile('await request.audit.record(event).catch(() => undefined);'), rows(QUEUED_PATH, 'queued'))).toEqual([]);
  });

  it('reports a durable row whose file only says durable in a comment and writes on the queue', () => {
    expect(run(durableFile('// the event is durable\nqueue.record(event);'), rows(DURABLE_PATH, 'durable'))).toContainEqual(expect.objectContaining({ specifier: 'notes.read', reason: expect.stringContaining('does not write through the attached durable writer') }));
  });

  it('reports a durable row whose writer uses the queued sink', () => {
    expect(run(durableFile('await request.audit.record(event);'), rows(DURABLE_PATH, 'durable'))).toMatchObject([
      { file: DURABLE_PATH, specifier: 'notes.read', reason: expect.stringContaining('durable writer') },
      { file: DURABLE_PATH, specifier: 'request.audit', reason: expect.stringContaining('queued handle') },
    ]);
  });

  it('reports a queued row whose file writes on the durable writer', () => {
    expect(run(queuedFile('await writer.record(event);'), rows(QUEUED_PATH, 'queued'))).toMatchObject([
      { file: QUEUED_PATH, specifier: 'notes.read', reason: expect.stringContaining('queued handle') },
      { file: QUEUED_PATH, specifier: 'writer', reason: expect.stringContaining('writes on the durable writer') },
    ]);
  });

  it('reports a queued row that has no reason', () => {
    expect(run(queuedFile('await request.audit.record(event);'), rows(QUEUED_PATH, 'queued', ''))).toMatchObject([{ specifier: 'notes.read', reason: expect.stringContaining('states why') }]);
  });

  it('reports a write on the durable writer that is not awaited, and one followed by a catch that swallows it', () => {
    expect(run(durableFile('writer.record(event);'), rows(DURABLE_PATH, 'durable'))).toMatchObject([{ specifier: 'writer', reason: expect.stringContaining('awaited') }]);
    expect(run(durableFile('await writer.record(event).catch(() => undefined);'), rows(DURABLE_PATH, 'durable'))).toMatchObject([{ specifier: 'writer', reason: expect.stringContaining('swallows') }]);
  });

  it('reports a delivery helper that is not awaited, and one followed by a catch', () => {
    expect(run(durableFile('storeThreadDelivery(durable, request, NOTES_READ_ACTION);'), rows(DURABLE_PATH, 'durable'))).toMatchObject([{ specifier: 'storeThreadDelivery', reason: expect.stringContaining('awaited or returned') }]);
    expect(run(durableFile('await storeNotesRead(durable, request, scope).catch(() => undefined);'), rows(DURABLE_PATH, 'durable'))).toMatchObject([{ specifier: 'storeNotesRead', reason: expect.stringContaining('swallows') }]);
  });

  it('holds a privileged row of the extension to the durable writer, awaited and through the transaction, next to a queued refusal', () => {
    const SAVE_PATH = 'ee/ask/src/lists/save.ts';
    const inventory = `${INVENTORY}\n| \`list.save\` | success | privileged | \`${SAVE_PATH}\` | privileged |\n| \`list.save.refused\` | refused | queued | \`${SAVE_PATH}\` | a refusal |`;
    const saveFile = (body: string) => ({ path: SAVE_PATH, text: `const LIST_SAVE_ACTION = 'list.save';\nconst LIST_SAVE_REFUSED_ACTION = 'list.save.refused';\n${body}\nrefusalAudit.record(refused).catch(() => undefined);` });
    expect(run(saveFile('await writer.record(event, { transaction });'), inventory)).toEqual([]);
    expect(run(saveFile('writer.record(event, { transaction });'), inventory)).toMatchObject([{ specifier: 'writer', reason: expect.stringContaining('awaited') }]);
    expect(run(saveFile('await writer.record(event);'), inventory)).toMatchObject([{ specifier: 'list.save', reason: expect.stringContaining('{ transaction }') }]);
  });

  it('reports an event of the extension that has no row, and a row whose file is not the one that writes it', () => {
    expect(run(durableFile('await writer.record(event);'), INVENTORY)).toMatchObject([{ file: DURABLE_PATH, specifier: 'notes.read', reason: expect.stringContaining('not in docs/audit-events.md') }]);
    expect(run(durableFile('await writer.record(event);'), rows('ee/ask/src/notes/other.ts', 'durable'))).toMatchObject([{ file: AUDIT_INVENTORY_PATH, specifier: 'notes.read' }, { file: DURABLE_PATH, reason: expect.stringContaining('not among the writers') }]);
  });
});

describe('an event the database writes', () => {
  const migration = { path: 'services/api/migrations/0099-removal.sql', text: "PERFORM public.audit_append(event_id, '00000000-0000-4000-8000-000000000000'::uuid, 'system',\n  'audit.thing.removed', 'success', NULL);" };
  const row = (path: string, file = migration.path) => `${INVENTORY}\n| \`audit.thing.removed\` | success | ${path} | \`${file}\` | why |`;
  const problems = (files: { path: string; text: string }[], inventory: string) => checkAuditRouting([...base, ...files], inventory).map((violation) => violation.specifier);

  it('has a row that names its migration, on the privileged path', () => {
    expect(problems([migration], row('privileged'))).toEqual([]);
    expect(problems([migration], INVENTORY)).toEqual(['audit.thing.removed']);
    expect(problems([migration], row('queued'))).toEqual(['audit.thing.removed']);
  });

  it('is not left in the inventory once the migration no longer writes it', () => {
    expect(problems([{ ...migration, text: '-- audit.thing.removed' }], row('privileged'))).toEqual(['audit.thing.removed']);
  });
});

describe('the repository', () => {
  it('writes every audit event on the path the inventory says, builds sinks and queues only where it may, and calls no sink', () => {
    const sources = loadTree(repoRoot, { include: AUDIT_ROUTING_SCAN_ROOTS });
    const migrations = loadTree(repoRoot, { include: AUDIT_MIGRATION_ROOTS, files: /\.sql$/ });
    expect(sources.length).toBeGreaterThan(100);
    expect(migrations.map((file) => file.path)).toContain('services/api/migrations/0040-audit-retention.sql');
    const files = [...sources, ...migrations];
    expect(formatViolations(checkAuditRouting(files, readFileSync(join(repoRoot, AUDIT_INVENTORY_PATH), 'utf8')))).toBe('');
  });
});

describe('the documentation of the check', () => {
  it('names the check, the files it scans and what it reports', () => {
    const text = readFileSync(join(repoRoot, 'docs/architecture-checks.md'), 'utf8');
    const section = text.slice(text.indexOf('## Audit routing'));
    expect(section).toContain('tools/workspace-checks/src/architecture/audit-routing.ts');
    for (const word of ['`services/`', '`createAuditSink`', '`createAuditStore`', '`mounted.sink`', '`readAudit`', '`docs/audit-events.md`', 'transaction', 'durable writer', 'swallows']) expect(section).toContain(word);
    expect(text).toContain('A sixth, [audit routing](#audit-routing)');
  });
});
