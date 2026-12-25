import { describe, expect, it } from 'vitest';
import { AppError } from '../errors.js';
import { createCursorCodec, type CursorBinding } from './cursor/codec.js';
import { filterHashOf } from './cursor/binding.js';
import { fakeClock, gateRequest, harness, LOCAL_PRINCIPAL, rowsOf, SOURCE_A, SOURCE_B, TEST_CURSOR_KEY, TEST_REFERENCE_KEYS, testCatalog, testTemplate, TestExecutor, type HarnessOptions } from '../testing/gate.js';
import { DEFAULT_BUDGETS } from './budgets.js';
import type { Row, Template } from './types.js';
import { versionedPolicy } from '../testing/versioned-policy.js';
import { changingRule } from '../testing/changing-rule.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';

const CYPHER = 'MATCH (n:Item) WHERE n.key = $key AND ($cursor IS NULL OR n.title > $cursor.title) RETURN n.title AS title ORDER BY n.title LIMIT $limit + 1';

function pagedTemplate(overrides: Partial<Template> = {}): Template {
  return testTemplate({
    id: 'paged-read',
    version: '1',
    cypher: CYPHER,
    paged: true,
    sort: 'title:asc',
    nextPosition: (rows: readonly Row[]) => {
      const last = rows.at(-1);
      return last === undefined ? undefined : { title: String(last['title']) };
    },
    ...overrides,
  });
}

function rig(template: Template, options: HarnessOptions = {}) {
  const clock = fakeClock(1_000_000);
  const executor = new TestExecutor((call) => Promise.resolve(rowsOf(call.rowLimit)));
  const parts = harness({ catalog: testCatalog([template]), executor, clock: clock.now, ...options });
  return { ...parts, clock };
}

const request = (overrides: Parameters<typeof gateRequest>[0] = {}) => gateRequest({ templateId: 'paged-read', limit: 2, ...overrides });
const code = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return 'none';
  } catch (error) {
    return error instanceof AppError ? error.code : 'not an AppError';
  }
};
const counting = (): Template => pagedTemplate({ countsPages: true });

function cursorWith(position: Record<string, string | number | boolean | null>, over: Partial<CursorBinding> = {}): string {
  const codec = createCursorCodec({ key: TEST_CURSOR_KEY, clock: fakeClock(1_000_000).now });
  return codec.mint({ source: SOURCE_A, principal: LOCAL_PRINCIPAL.id, policyVersion: 'none', filterHash: filterHashOf({ params: { key: 'k1' }, mask: false }, TEST_REFERENCE_KEYS.filterHash), sort: 'title:asc', target: 'paged-read', targetVersion: '1', ...over }, position);
}

describe('a template that numbers its pages', () => {
  it('answers page 1 for a read with no cursor, and 2 and 3 for the pages after it', async () => {
    const { gate } = rig(counting());
    const first = await gate.run(request());
    expect(first.pageIndex).toBe(1);
    const second = await gate.run(request({ cursor: first.nextCursor }));
    expect(second.pageIndex).toBe(2);
    const third = await gate.run(request({ cursor: second.nextCursor }));
    expect(third.pageIndex).toBe(3);
  });

  it('keeps the position of the template as it was, and shows the template no page field', async () => {
    const { gate, executor } = rig(counting());
    const first = await gate.run(request());
    await gate.run(request({ cursor: first.nextCursor }));
    expect(executor.calls[1]?.parameters['cursor']).toEqual({ title: 'item 2' });
  });

  it('refuses a cursor that holds no page field, without reading the source', async () => {
    const plain = rig(pagedTemplate());
    const old = await plain.gate.run(request());
    const { gate, executor } = rig(counting());
    expect(await code(gate.run(request({ cursor: old.nextCursor })))).toBe('CURSOR_INVALIDATED');
    expect(executor.calls).toHaveLength(0);
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2, '2', null, true])('refuses a cursor whose page field is %s, without reading the source', async (page) => {
    const { gate, executor } = rig(counting());
    expect(await code(gate.run(request({ cursor: cursorWith({ title: 'item 2', page }) })))).toBe('CURSOR_INVALIDATED');
    expect(executor.calls).toHaveLength(0);
  });

  it('accepts the largest whole page number and answers it', async () => {
    const { gate } = rig(counting());
    const page = await gate.run(request({ cursor: cursorWith({ title: 'item 2', page: Number.MAX_SAFE_INTEGER - 1 }) }));
    expect(page.pageIndex).toBe(Number.MAX_SAFE_INTEGER - 1);
  });

  it('refuses a cursor of another source, template, sort, policy version or filter set, and returns no page number', async () => {
    const { gate, executor } = rig(counting());
    const first = await gate.run(request());
    const other = { cursor: first.nextCursor };
    expect(await code(gate.run(request({ ...other, sourceId: SOURCE_B })))).toBe('CURSOR_INVALIDATED');
    expect(await code(gate.run(request({ ...other, params: { key: 'k2' } })))).toBe('CURSOR_INVALIDATED');
    expect(await code(gate.run(request({ ...other, principal: { ...LOCAL_PRINCIPAL, id: 'someone-else' } })))).toBe('CURSOR_INVALIDATED');
    const other2 = rig(pagedTemplate({ countsPages: true, version: '2' }), { cursors: createCursorCodec({ key: TEST_CURSOR_KEY, clock: fakeClock(1_000_000).now }) });
    expect(await code(other2.gate.run(request(other)))).toBe('CURSOR_INVALIDATED');
    const resorted = rig(pagedTemplate({ countsPages: true, sort: 'title:desc' }), { cursors: createCursorCodec({ key: TEST_CURSOR_KEY, clock: fakeClock(1_000_000).now }) });
    expect(await code(resorted.gate.run(request(other)))).toBe('CURSOR_INVALIDATED');
    const policy = rig(counting(), { seams: { policy: versionedPolicy(() => 2) }, cursors: createCursorCodec({ key: TEST_CURSOR_KEY, clock: fakeClock(1_000_000).now }) });
    expect(await code(policy.gate.run(request(other)))).toBe('CURSOR_INVALIDATED');
    expect(executor.calls).toHaveLength(1);
  });

  it('refuses a cursor made under another rule, so that the page number it holds is not carried over, and reads nothing', async () => {
    const rule = changingRule(mappingOf(sourceWith(SOURCE_A)), { entityTypes: ['order_line'], relationshipTypes: [] });
    const { gate, executor } = rig(counting(), { seams: { policy: rule.policy }, declaredTypesOf: rule.declaredTypesOf });
    const principal = { ...LOCAL_PRINCIPAL, role: 'investigator' as const, grantsVersion: 1, grants: [{ sourceId: SOURCE_A, viewSensitive: false }] };
    const first = await gate.run(request({ principal }));
    const next = () => gate.run(request({ principal, cursor: first.nextCursor }));
    expect((await next()).pageIndex).toBe(2);
    for (const other of [{ entityTypes: [], relationshipTypes: ['KNOWS'] }, undefined]) {
      rule.change(other);
      expect(await code(next())).toBe('CURSOR_INVALIDATED');
    }
    expect(executor.calls).toHaveLength(2);
    rule.change({ entityTypes: ['order_line'], relationshipTypes: [] });
    expect((await next()).pageIndex).toBe(2);
  });

  it('refuses a cursor with one changed character, whatever page it names', async () => {
    const { gate } = rig(counting());
    const first = await gate.run(request());
    const cursor = first.nextCursor ?? '';
    const changed = cursor.slice(0, -2) + (cursor.at(-2) === 'A' ? 'B' : 'A') + cursor.slice(-1);
    expect(await code(gate.run(request({ cursor: changed })))).toBe('CURSOR_INVALIDATED');
  });

  it('gives a page whose cursor was withheld its own number and no cursor', async () => {
    const long = 'x'.repeat(DEFAULT_BUDGETS.maxValueBytes + 1);
    const executor = new TestExecutor((call) => Promise.resolve({ status: 'rows' as const, rows: Array.from({ length: call.rowLimit }, () => ({ title: long })) }));
    const { gate } = rig(pagedTemplate({ countsPages: true, positionValues: ['title'] }), { executor });
    const page = await gate.run(request());
    expect(page.hasMore).toBe(true);
    expect(page.cursorWithheld).toBe(true);
    expect(page.nextCursor).toBeUndefined();
    expect(page.pageIndex).toBe(1);
  });
});

describe('a template that does not number its pages', () => {
  it('mints the cursor it always minted, answers no page number and reads a cursor without a page field', async () => {
    const { gate } = rig(pagedTemplate());
    const first = await gate.run(request());
    expect('pageIndex' in first).toBe(false);
    const payload = JSON.parse(Buffer.from((first.nextCursor ?? '').split('.')[1] ?? '', 'base64url').toString('utf8')) as { d: Record<string, unknown> };
    expect(payload.d).toEqual({ title: 'item 2' });
    const second = await gate.run(request({ cursor: first.nextCursor }));
    expect('pageIndex' in second).toBe(false);
  });
});
