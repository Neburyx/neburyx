import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { UNAVAILABLE_SUMMARIZER } from './testing/case-summarizer.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createEnterpriseExtension } from './index.js';
import { makeAskFolder, removeAskFolders } from './testing/ask-folder.js';

describe('the enterprise extension', () => {
  it('has one route group of the routes of a turn, a question and a summary, and none for the status, which is the application\'s own', () => {
    const extension = createEnterpriseExtension();
    const [group, ...others] = extension.routeGroups;
    expect(others).toEqual([]);
    expect((group?.routes ?? []).map((entry) => [entry.method, entry.url, entry.permission])).toEqual([['GET', '/v1/assistant/investigations/:id/thread', 'principal'], ['POST', '/v1/assistant/investigations/:id/thread/clear', 'principal'], ['GET', '/v1/assistant/threads', 'principal'], ['POST', '/v1/assistant/threads/lookup', 'principal'], ['GET', '/v1/investigations/:id/screenings/:screeningId', 'principal'], ['POST', '/v1/assistant/turns', 'principal'], ['POST', '/v1/ask', 'principal'], ['POST', '/v1/ask/continue', 'principal'], ['POST', '/v1/summary', 'principal'], ['POST', '/v1/investigations/:id/draft/ai-notes', 'principal'], ['GET', '/v1/investigations/:id/draft/ai-notes', 'principal']]);
  });

  it('refuses the first route of its group when the request reports the routes off, and records the refusal', async () => {
    const [group] = createEnterpriseExtension().routeGroups;
    const events: unknown[] = [];
    const request = { principalId: 'p', principalRole: 'investigator' as const, previewOn: false, traceId: 'tr-1', audit: { record: async (event: unknown) => void events.push(event) }, askClassifier: { availability: () => ({ available: false, reason: 'x' }), classify: async () => ({ ok: false as const, cause: 'unavailable' as const }) }, caseSummarizer: UNAVAILABLE_SUMMARIZER, signal: new AbortController().signal };
    await expect(group?.routes[0]?.handler(request) ?? Promise.resolve()).rejects.toMatchObject({ code: 'ACCESS_DENIED', reason: 'ai-off', audited: true });
    expect(events).toHaveLength(1);
  });

  it('names a migrations folder that exists in the repository and holds the audit table', () => {
    const folder = createEnterpriseExtension().migrationsDirectory;
    expect(folder).toBeDefined();
    if (folder === undefined) return;
    expect(existsSync(folder)).toBe(true);
    expect(folder).toBe(fileURLToPath(new URL('../../migrations', import.meta.url)));
    const statements = readdirSync(folder)
      .filter((file) => file.endsWith('.sql'))
      .map((file) => readFileSync(join(folder, file), 'utf8'))
      .join('\n');
    expect(statements).toContain('CREATE TABLE IF NOT EXISTS audit_events');
    expect(statements).toContain('CREATE TABLE ask_runs');
    expect(statements).toContain('DROP TABLE ask_plans');
    expect(statements).toContain('ALTER TABLE ask_runs ADD COLUMN intent');
    expect(statements).toContain('CREATE TABLE summary_runs');
    expect(statements).toContain('CREATE TABLE summary_run_calls');
    expect(statements).toContain('CREATE TABLE summary_run_removals');
  });

  it('hands the sink the application attached to the audited call, which has none before, and returns it unchanged', async () => {
    const extension = createEnterpriseExtension();
    expect(extension.auditSink()).toBeUndefined();
    const stores = extension.openStores?.({ databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => 'id', onConnectionError: () => undefined });
    expect(stores).toBeDefined();
    expect(extension.auditSink()).toBeUndefined();
    const attached = { record: async () => undefined };
    extension.attachAudit?.(attached);
    expect(extension.auditSink()).toBe(attached);
    await stores?.close();
  });

  it('opens a run store, and one close ends it and is safe to call twice, and a failing close is reported', async () => {
    const closed: string[] = [];
    const runStore = () => ({ record: async () => undefined, close: async () => void closed.push('runs') });
    const extension = createEnterpriseExtension({ runStore });
    const opened = extension.openStores?.({ databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => 'id', onConnectionError: () => undefined });
    await opened?.close();
    await opened?.close();
    expect(closed).toEqual(['runs']);

    const failing = createEnterpriseExtension({ runStore: () => ({ record: async () => undefined, close: () => Promise.reject(new Error('end failed')) }) });
    const other = failing.openStores?.({ databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => 'id', onConnectionError: () => undefined });
    await expect(other?.close()).rejects.toThrow('end failed');
  });

  it('has no stored question, no maintenance task and no second Ask path, and no classifier before it is configured and an audit sink is attached', () => {
    const extension = createEnterpriseExtension() as unknown as Record<string, unknown>;
    expect(extension['planStore']).toBeUndefined();
    expect(extension['maintenanceTasks']).toBeUndefined();
    expect(extension['askPlanner']).toBeUndefined();
    expect((extension as unknown as { askClassifier: () => unknown })['askClassifier']()).toBeUndefined();
  });

  describe('the model behind the audit', () => {
    const SETTINGS = { preview: true };
    const CONTEXT = { sourceIds: ['source-a'] };
    const FOLDER = makeAskFolder(CONTEXT.sourceIds);
    afterAll(removeAskFolders);
    const ENV = { NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: FOLDER, NEBURYX_ASK_CLASSIFICATION_MODEL: 'claude-sonnet-5-5' };
    const SINK_CONTEXT = { databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => 'id', onConnectionError: () => undefined };

    it('is undefined before the configuration, and with no durable writer attached a call is refused before the provider is reached', async () => {
      const unconfigured = createEnterpriseExtension();
      expect(unconfigured.model()).toBeUndefined();
      const stores = unconfigured.openStores?.(SINK_CONTEXT);
      unconfigured.attachAudit?.({ record: async () => undefined });
      expect(unconfigured.model()).toBeUndefined();
      await stores?.close();

      const withoutWriter = createEnterpriseExtension();
      const withoutStores = withoutWriter.openStores?.(SINK_CONTEXT);
      expect((await withoutWriter.configure?.(SETTINGS, ENV, CONTEXT))?.ok).toBe(true);
      const queued: unknown[] = [];
      withoutWriter.attachAudit?.({ record: async (event) => void queued.push(event) });
      const model = withoutWriter.model();
      expect(model).toBeDefined();
      await expect(model?.call({ promptId: 'test.prompt', version: 1, instructions: 'x', values: 'y' }, { action: 'test.call', actorId: 'a', actorRole: 'investigator', traceId: 't' }, new AbortController().signal)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
      expect(queued).toEqual([]);
      await withoutStores?.close();
    });

    it('is the audited call once both the configuration and a sink exist, and stays undefined when the configuration is refused', async () => {
      const extension = createEnterpriseExtension();
      expect((await extension.configure?.(SETTINGS, ENV, CONTEXT))?.ok).toBe(true);
      const stores = extension.openStores?.(SINK_CONTEXT);
      extension.attachDurableAudit?.({ record: async () => undefined });
      const model = extension.model();
      expect(model).toBeDefined();
      expect(typeof model?.call).toBe('function');
      expect(typeof model?.asProvider).toBe('function');
      await stores?.close();

      const refused = createEnterpriseExtension();
      expect((await refused.configure?.(SETTINGS, { ...ENV, NEBURYX_ASK_API_KEY: undefined }, CONTEXT))?.ok).toBe(false);
      const other = refused.openStores?.(SINK_CONTEXT);
      expect(refused.model()).toBeUndefined();
      await other?.close();
    });
  });

  it('builds no audit sink: it has no member that does, and it never reaches the audit package', () => {
    expect(createEnterpriseExtension()).not.toHaveProperty('createAuditSink');
    expect(createEnterpriseExtension().openStores).toBeDefined();
    const sources = readdirSync(fileURLToPath(new URL('.', import.meta.url)), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.startsWith('testing'));
    for (const file of sources) expect(readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8'), file).not.toContain('@neburyx/ee-audit');
  });
});
