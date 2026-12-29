import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, V, answerOf, ok, rig } from '../testing/assistant-rig.js';
import { readAssistantSettings } from './settings.js';
import { productStarterOffer } from './starter-production.js';
import { starterReadOf } from './starter-read.js';

// the real reading, watched: what a turn says of who masked a value shows in nothing it sends, only in the elements it rebuilds
vi.mock('./starter-read.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./starter-read.js')>();
  return { ...actual, starterReadOf: vi.fn(actual.starterReadOf) };
});

afterAll(removeAskFolders);

describe('the elements a turn rebuilds from a read', () => {
  it.each([
    [true, 'policy'],
    [false, 'request'],
  ] as const)('say the policy masked a value only where the policy masks for the person (%s)', async (policyMasks, maskedBy) => {
    vi.mocked(starterReadOf).mockClear();
    const read = readAssistantSettings({});
    if (!read.ok) throw new Error('the default settings are not valid');
    const model = fakeModel()
      .respondWithTools([{ name: 'view', args: {} }])
      .respondWithTools([{ name: 'get_elements', args: { keys: ['n1'] } }])
      .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: `${V.title} A-1 is in view.`, cites: ['n1'] }] }] } }])
      .respond(new AIMessage('Done.'));
    const r = await rig({ reply: ok('{"route":"view"}'), agent: { model, maxCalls: 8, starter: productStarterOffer({ settings: () => read.settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined }) } });
    await answerOf(r.route.handler(r.request(VIEW_BODY, { policyMasks: async () => policyMasks })));
    expect(vi.mocked(starterReadOf).mock.calls.map((call) => call[1])).toEqual([maskedBy]);
  });
});
