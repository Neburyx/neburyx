import type { SavedListStore } from '@neburyx/ee-ask';
import { afterAll, describe, expect, it } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { appOf, boot, NO_PROVIDER, noSource, removeAgentBootFolders, statusOf, UNKNOWN_INVESTIGATION, withSource, type Booted } from '../testing/agent-boot.js';
import { initialDraftDocuments } from '../investigations/draft.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';

afterAll(removeAgentBootFolders);

const URL = `/v1/investigations/${UNKNOWN_INVESTIGATION}/checked-list`;
const mounted = (booted: Booted): boolean => registeredRoutesOf(appOf(booted)).some((entry) => entry.method === 'GET' && entry.url === '/v1/investigations/:id/checked-list');

describe('the read of a saved checked list', () => {
  it('MountedWhileAgentUnavailable: is mounted wherever the extension is loaded, the agent available or not configured', async () => {
    for (const config of [withSource, noSource]) {
      const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: config });
      expect(booted.errors.join('')).toBe('');
      expect(booted.loads()).toBe(1);
      expect(mounted(booted)).toBe(true);
      const answer = await appOf(booted).inject({ url: URL });
      expect([answer.statusCode, (answer.json() as { error?: { code?: string } }).error?.code]).toEqual([404, 'NOT_FOUND']);
      await appOf(booted).close();
    }
    const unconfigured = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: noSource });
    expect((await statusOf(unconfigured)).agent).toEqual({ available: false, reason: 'not configured' });
    expect(mounted(unconfigured)).toBe(true);
    await appOf(unconfigured).close();
  });

  it('PlainNotFoundWithoutExtension: a build without the extension has no such route, and its 404 names neither the agent nor the extension', async () => {
    const without = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource }, { build: 'without-extension' });
    expect(mounted(without)).toBe(false);
    const answer = await appOf(without).inject({ url: URL });
    expect(answer.statusCode).toBe(404);
    expect(answer.body.toLowerCase()).not.toMatch(/agent|extension|checked|saved/);
    await appOf(without).close();
  });

  it('ReaderRuleIsTheHostBinding: a person who may not open the investigation is answered the NOT_FOUND of an unknown one, with no list read and no source read, and its owner reaches the list', async () => {
    const store = memoryAppStore();
    const OWNED = '0192f000-0000-7000-8000-00000000bbbb';
    store.investigations.push({
      id: OWNED,
      sourceId: 'demo',
      sourceIdentityHash: 'i',
      ownerId: '0192f000-0000-7000-8000-0000000000aa',
      title: 'Saved by someone else',
      caseRef: null,
      startingEntityType: null,
      startingStableId: null,
      status: 'open',
      createdAt: '2026-12-01T10:00:00.000Z',
      lastEditedAt: '2026-12-01T10:00:00.000Z',
      closedAt: null,
      archivedAt: null,
      version: 1,
    });
    const documents = initialDraftDocuments({ entityType: 'TypeA', stableId: 'a-1' });
    store.drafts.push({
      id: '0192f000-0000-7000-8000-00000000cccc',
      version: 1,
      notes: null,
      basedOnViewId: null,
      investigationId: OWNED,
      layout: documents.layout,
      queryContext: documents.queryContext,
      mappingHash: 'h',
    });
    const shown: string[] = [];
    const lists: SavedListStore = {
      transaction: async () => {
        throw new Error('nothing is saved here');
      },
      readInvestigation: async () => undefined,
      readShown: async (investigationId, readerId) => {
        shown.push(`${investigationId}/${readerId}`);
        return undefined;
      },
      hasShown: async () => true,
      close: async () => undefined,
    };
    const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource }, { appStore: store, savedListStore: () => lists });
    const bodyOf = (answer: { json(): unknown }) => {
      const { error } = answer.json() as { error: Record<string, unknown> };
      return { ...error, traceId: undefined };
    };
    const stranger = await appOf(booted).inject({ url: `/v1/investigations/${OWNED}/checked-list` });
    const unknown = await appOf(booted).inject({ url: URL });
    const gateReads = booted.audits.filter((event) => event.sourceId !== undefined).length;
    expect([stranger.statusCode, bodyOf(stranger)]).toEqual([unknown.statusCode, bodyOf(unknown)]);
    expect([stranger.statusCode, shown, gateReads]).toEqual([404, [], 0]);
    const row = store.investigations[0];
    if (row !== undefined) store.investigations[0] = { ...row, ownerId: LOCAL_IDENTITY.principal.id };
    await appOf(booted).inject({ url: `/v1/investigations/${OWNED}/checked-list` });
    expect(shown).toEqual([`${OWNED}/${LOCAL_IDENTITY.principal.id}`]);
    await appOf(booted).close();
  });
});
