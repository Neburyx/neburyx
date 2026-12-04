import { createEvidenceStore, createHostDispatch, getElementsOperation, getElementsTool, type HostTool } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import { checkToolPolicy, policyToolOf, type PolicyContext } from './tool-policy.js';

const CONTEXT: PolicyContext = { operations: ['get_elements'], ceilings: { steps: 4, reads: 20, pages: 5, concurrentReads: 1, references: 100 }, runCeilings: { steps: 12 } };

function getElements(): HostTool {
  const store = createEvidenceStore(() => undefined);
  const starter = getElementsTool({ sourceId: 'src-1', record: store.record });
  const dispatch = createHostDispatch({
    request: { principalId: 'p-1', principalRole: 'investigator', previewOn: true, traceId: 't-1', signal: new AbortController().signal } as never, // the dispatch is built to read the tool and never used to read
    scope: { sourceId: 'src-1', investigationId: 'inv-1', mask: true },
    durable: () => undefined,
    ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 },
    limits: { steps: { setting: 'STEPS', max: 12 }, pages: { setting: 'PAGES', max: 20 }, references: { setting: 'REFERENCES', max: 100 }, concurrentReads: { setting: 'CONCURRENT', max: 2 }, hops: { setting: 'HOPS', max: 4 }, rows: { setting: 'ROWS' } },
    operations: [getElementsOperation()],
    bindings: { get_elements: { operation: 'get_elements' } },
  });
  const implementation = dispatch.readTool(starter.spec);
  if (implementation === undefined) throw new Error('the tool was not built');
  return { implementation: starter.wrap(implementation), kind: 'read', operation: 'get_elements', counts: starter.counts };
}

describe('the policy check on get_elements', () => {
  it('passes: a read tool with a strict schema, bound to its registered operation, no scope or query field, its ceilings configured', () => {
    expect(checkToolPolicy(policyToolOf('get_elements', getElements()), CONTEXT)).toMatchObject({ kind: 'read', ok: true, failures: [] });
  });

  it('fails when the gate has not registered the operation', () => {
    expect(checkToolPolicy(policyToolOf('get_elements', getElements()), { ...CONTEXT, operations: [] }).ok).toBe(false);
  });
});
