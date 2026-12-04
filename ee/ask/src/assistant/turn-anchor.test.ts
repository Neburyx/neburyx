import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, VIEW_KEYS, V, answerOf, ok, rig, type RigOptions } from '../testing/assistant-rig.js';

afterAll(removeAskFolders);

const SOURCE = 'demo';
const ENTITY = (id: string) => ({ sourceId: SOURCE, entityType: V.anchor, stableId: id });
const ROUTE = ok('{"route":"view"}');
const turn = async (over: Partial<RigOptions>) => {
  const t = await rig({ reply: ROUTE, ...over });
  await answerOf(t.route.handler(t.request(VIEW_BODY)));
  return t;
};
const routerValues = (t: Awaited<ReturnType<typeof rig>>): string => t.fixture.calls.find((call) => call.promptId === 'assistant.route')?.values ?? '';
const viewLines = (values: string): string[] => values.split('\n').filter((line) => /^c\d+ \| /.test(line));

describe('the thread\'s anchor in the router\'s view', () => {
  it('leaves the view as it was when the capability throws, rejects or gives nothing, and the turn goes on', async () => {
    const plain = await turn({});
    const base = routerValues(plain);
    expect(viewLines(base).length).toBeGreaterThan(0);
    for (const investigationAnchor of [
      async () => {
        throw new Error('the record is gone');
      },
      () => Promise.reject(new Error('the record is gone')),
      async () => undefined,
    ]) {
      const t = await turn({ investigationAnchor });
      expect(routerValues(t)).toBe(base);
      expect(t.events.map((event) => event.action)).toEqual(plain.events.map((event) => event.action));
    }
  });

  it('ignores an anchor of another source', async () => {
    const t = await turn({ investigationAnchor: async () => ({ ...ENTITY('A-1'), sourceId: 'other' }) });
    expect(routerValues(t)).toBe(routerValues(await turn({})));
  });

  it('marks the line of the entity the investigation was opened on, for the one the view holds', async () => {
    const t = await turn({ investigationAnchor: async () => ENTITY('A-2') });
    const marked = viewLines(routerValues(t));
    expect(marked.filter((line) => line.endsWith(' (anchor)'))).toHaveLength(1);
    expect(marked.find((line) => line.endsWith(' (anchor)'))).toContain('"A-2"');
  });

  it('reads the anchor only after the access check has passed, and for the request\'s own investigation and source', async () => {
    const asked: string[][] = [];
    const investigationAnchor = async (investigationId: string, sourceId: string) => {
      asked.push([investigationId, sourceId]);
      return undefined;
    };
    const refused = await rig({ reply: ROUTE, readable: 'investigation', investigationAnchor });
    await refused.route.handler(refused.request(VIEW_BODY)).catch(() => undefined);
    expect(asked).toEqual([]);
    await turn({ investigationAnchor });
    expect(asked).toEqual([[VIEW_BODY.investigationId, VIEW_BODY.sourceId]]);
  });

  it('behaves as before on a request that holds no capability', async () => {
    const t = await turn({});
    expect(viewLines(routerValues(t)).some((line) => line.includes('(anchor)'))).toBe(false);
  });

  it('writes one line for the operator, with no id, when the read fails, and none when it gives nothing', async () => {
    const logs: { fields: Record<string, unknown>; message: string }[] = [];
    await turn({ logs, investigationAnchor: async () => Promise.reject(new Error('the record is gone')) });
    expect(logs.filter((line) => line.fields.event === 'assistant.anchor_unavailable')).toEqual([{ fields: { event: 'assistant.anchor_unavailable' }, message: expect.any(String) }]);
    const quiet: typeof logs = [];
    await turn({ logs: quiet, investigationAnchor: async () => undefined });
    expect(quiet.some((line) => line.fields.event === 'assistant.anchor_unavailable')).toBe(false);
  });

  it('ends the turn when the request is cancelled while the anchor is read', async () => {
    const controller = new AbortController();
    const t = await rig({
      reply: ROUTE,
      investigationAnchor: async () => {
        controller.abort();
        throw new Error('cancelled');
      },
    });
    await expect(answerOf(t.route.handler({ ...t.request(VIEW_BODY), signal: controller.signal }))).rejects.toThrow();
    expect(routerValues(t)).toBe('');
  });
});
