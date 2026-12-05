import { createHostDispatch, findPathsOperation, findPathsTool, type HostTool } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import { PATH_TOOL_OF_MODE, pathToolFailures } from './starter-offering.js';
import { checkToolPolicy, checkToolRegistry, policyToolOf, type PolicyContext } from './tool-policy.js';

const CONTEXT: PolicyContext = { operations: ['find_paths_between'], ceilings: { steps: 4, reads: 20, pages: 5, concurrentReads: 1, references: 100 }, runCeilings: { steps: 12 } };
const TYPES = ['link-a', 'link-b'];

function findPaths(): HostTool {
  const starter = findPathsTool({ sourceId: 'src-1', relationshipTypes: TYPES, limits: { maxHops: 4, maxPaths: 25 }, record: () => 'c1' });
  const dispatch = createHostDispatch({
    request: { principalId: 'p-1', principalRole: 'investigator', previewOn: true, traceId: 't-1', signal: new AbortController().signal } as never, // the dispatch is built to read the tool and never used to read
    scope: { sourceId: 'src-1', investigationId: 'inv-1', mask: true },
    durable: () => undefined,
    ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 },
    limits: { steps: { setting: 'STEPS', max: 12 }, pages: { setting: 'PAGES', max: 20 }, references: { setting: 'REFERENCES', max: 100 }, concurrentReads: { setting: 'CONCURRENT', max: 2 }, hops: { setting: 'HOPS', max: 4 }, rows: { setting: 'ROWS' } },
    operations: [findPathsOperation(TYPES)],
    bindings: { find_paths: { operation: starter.operation } },
  });
  const implementation = dispatch.readTool(starter.spec);
  if (implementation === undefined) throw new Error('the tool was not built');
  return { implementation: starter.wrap(implementation), kind: 'read', operation: starter.operation, counts: starter.counts, clamps: starter.clamps, describe: starter.describe };
}

describe('the policy check on find_paths', () => {
  it('passes: a read tool with a strict schema, bound to its registered operation, no scope or query field, its ceilings configured', () => {
    expect(checkToolPolicy(policyToolOf('find_paths', findPaths()), CONTEXT)).toMatchObject({ kind: 'read', ok: true, failures: [] });
  });

  it('fails when the gate has not registered the operation', () => {
    expect(checkToolPolicy(policyToolOf('find_paths', findPaths()), { ...CONTEXT, operations: [] }).ok).toBe(false);
  });
});

describe('a registry without find_paths', () => {
  it('passes the policy check for the other tools exactly as it does with find_paths', () => {
    const other = policyToolOf('find_paths', findPaths());
    const keys = { ...other, name: 'other_read', operation: 'find_paths_between' };
    const without = checkToolRegistry([keys], CONTEXT);
    const withIt = checkToolRegistry([keys, other], CONTEXT);
    expect(without.map((result) => [result.name, result.ok])).toEqual([['other_read', true]]);
    expect(withIt.filter((result) => result.name === 'other_read')).toEqual(without);
  });
});

describe('the path tool agent mode is offered', () => {
  it('is listed once, as a read tool bound to its one registered operation, and a second path tool or another binding fails the list', () => {
    const tool = findPaths();
    const listed = [{ name: 'find_paths', kind: tool.kind, operation: tool.operation ?? '' }];
    expect(listed).toEqual([PATH_TOOL_OF_MODE.agent]);
    expect(pathToolFailures('agent', listed)).toEqual([]);
    expect(pathToolFailures('agent', [...listed, { name: 'shortest-paths', kind: 'read', operation: 'shortest-paths' }]).length).toBeGreaterThan(0);
    expect(pathToolFailures('agent', [{ ...listed[0], operation: 'find_paths_elsewhere' } as (typeof listed)[number]]).length).toBeGreaterThan(0);
  });
});
