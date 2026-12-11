import { afterAll, describe, expect, it } from 'vitest';
import { AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID } from '../../../services/api/src/gate/templates/aggregate-evidence.js';
import { DERIVED_EDGE_SUPPORT_ID } from '../../../services/api/src/gate/templates/derived-edge-support.js';
import type { ExecuteCall, ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import { runVerifier, textOf } from './testing/pack-tools.js';
import { aggregateRef, aggregateSampleRow, derivedRef, el, endIdsOf, linkRef, removeWebRoot, SAME_GADGET_RULE, sameGadgetChain, startSuite } from './testing/rig.js';

afterAll(removeWebRoot);

interface Manifest {
  readonly counts: { readonly nodes: number; readonly edges: number; readonly evidenceRefs: number };
  readonly completeness: { readonly partial: boolean; readonly partialQueryLines?: number[]; readonly unavailableEvidenceRefs: string[]; readonly notRetrieved?: { readonly value?: number; readonly quality: string; readonly scope: string } };
}

const linesOf = (bytes: Uint8Array, name: string): Record<string, unknown>[] =>
  textOf(bytes, name).trim().split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as Record<string, unknown>);

/** The text a manifest lists an unavailable relationship by: the unpadded base64url of the JSON of its reference. */
const edgeRefSegmentOf = (reference: unknown): string => Buffer.from(JSON.stringify(reference)).toString('base64url');

const manifestOf = (bytes: Uint8Array): Manifest => JSON.parse(textOf(bytes, 'manifest.json')) as Manifest;

const links = { 'L-none': {}, 'L-two': { firstRecord: 'rec-1', secondRecord: 'rec-2' } } as const;
const linkRig = { linkMapping: { evidence: ['firstRecord', 'secondRecord'] }, links: Object.keys(links), linkProps: (id: string) => (id === 'L-none' ? links['L-none'] : links['L-two']) };

const supports = (call: ExecuteCall, count: number): ExecuteOutcome => ({ status: 'rows', rows: Array.from({ length: Math.min(count, call.rowLimit) }, (_unused, index) => sameGadgetChain('W-1', 'W-2', `GT-${index}`)) });

const widgets = [el('widget', 'W-1'), el('widget', 'W-2')];

describe('a capture in which the evidence of a relationship is not available', () => {
  it('lists that relationship as absent with the state the evidence read reports, lists no other, and still passes verify-pack', async () => {
    const suite = await startSuite({ rig: linkRig });
    const { bytes } = await suite.captured({ entities: widgets, edges: [linkRef('L-none'), linkRef('L-two')] });
    const evidence = linesOf(bytes, 'evidence.jsonl');
    expect(evidence).toEqual([
      { edgeRef: linkRef('L-none'), evidenceRefs: [], unavailable: { code: 'EVIDENCE_NOT_AVAILABLE' } },
      { edgeRef: linkRef('L-two'), evidenceRefs: ['rec-1', 'rec-2'] },
    ]);
    expect(manifestOf(bytes).completeness.unavailableEvidenceRefs).toEqual([edgeRefSegmentOf(linkRef('L-none'))]);
    const verdict = await runVerifier(bytes, suite.publicKeyPem);
    expect(verdict.exit).toBe(0);
    expect(verdict.stdout).toContain('capture: complete, 1 evidence references unavailable');
    await suite.rig.stop();
  });
});

describe('a capture cut short', () => {
  const withSupports = (count: number) =>
    startSuite({ rig: { derived: [SAME_GADGET_RULE], answer: (call) => (call.templateId === DERIVED_EDGE_SUPPORT_ID ? supports(call, count) : undefined) } });
  const derivedView = { entities: widgets, derived: [derivedRef('same-gadget', 'W-1', 'W-2')] };

  it('says partial and names the query line when the read of the supports of a derived relationship reaches its cap, and still passes verify-pack saying so', async () => {
    const suite = await withSupports(Number.MAX_SAFE_INTEGER);
    const { bytes } = await suite.captured(derivedView);
    const queries = linesOf(bytes, 'queries.jsonl');
    const cut = queries.flatMap((query, index) => (query['partial'] === true ? [index + 1] : []));
    expect(queries.filter((query) => query['partial'] === true).map((query) => query['templateId'])).toEqual([DERIVED_EDGE_SUPPORT_ID]);
    expect(manifestOf(bytes).completeness).toMatchObject({ partial: true, partialQueryLines: cut });
    const verdict = await runVerifier(bytes, suite.publicKeyPem);
    expect(verdict.exit).toBe(0);
    expect(verdict.stdout).toContain('capture: partial');
    await suite.rig.stop();
  });

  it('says complete when the same read fits its cap', async () => {
    const suite = await withSupports(1);
    const { bytes } = await suite.captured(derivedView);
    expect(manifestOf(bytes).completeness.partial).toBe(false);
    expect((await runVerifier(bytes, suite.publicKeyPem)).stdout).toContain('capture: complete');
    await suite.rig.stop();
  });
});

describe('the counts of a manifest', () => {
  const ruled = (call: ExecuteCall): ExecuteOutcome | undefined => {
    const [from = '', to = ''] = endIdsOf(call);
    if (call.templateId === AGGREGATE_SAMPLE_ID) return { status: 'rows', rows: [aggregateSampleRow(from, to)] };
    if (call.templateId === AGGREGATE_SUMMARY_ID) return { status: 'rows', rows: [{ members: 4, first: null, last: null }] };
    if (call.templateId === DERIVED_EDGE_SUPPORT_ID) return { status: 'rows', rows: [sameGadgetChain(from, to)] };
    return undefined;
  };

  it('equal the lines of the files and carry the quality and scope the reader gave', async () => {
    const suite = await startSuite({ rig: { ...linkRig, derived: [SAME_GADGET_RULE], answer: ruled } });
    const { bytes } = await suite.captured({ entities: widgets, edges: [linkRef('L-none'), linkRef('L-two')], aggregates: [aggregateRef('W-1')], derived: [derivedRef('same-gadget', 'W-1', 'W-2')] });
    const manifest = manifestOf(bytes);
    const elements = linesOf(bytes, 'elements.jsonl');
    expect(manifest.counts.nodes).toBe(elements.filter((line) => line['kind'] === 'node').length);
    expect(manifest.counts.edges).toBe(elements.filter((line) => line['kind'] === 'edge').length);
    expect(manifest.counts.evidenceRefs).toBe(linesOf(bytes, 'evidence.jsonl').reduce((sum, line) => sum + (line['evidenceRefs'] as unknown[]).length, 0));
    const notRetrieved = manifest.completeness.notRetrieved;
    expect(notRetrieved).toBeDefined();
    expect(['exact', 'estimated', 'lowerBound', 'unknown']).toContain(notRetrieved?.quality);
    expect(notRetrieved?.scope.length).toBeGreaterThan(0);
    if (notRetrieved?.quality === 'unknown') expect(notRetrieved).not.toHaveProperty('value');

    const evidence = linesOf(bytes, 'evidence.jsonl');
    const aggregate = evidence.find((line) => (line['edgeRef'] as Record<string, unknown>)['aggregate'] !== undefined);
    const derived = evidence.find((line) => (line['edgeRef'] as Record<string, unknown>)['derived'] !== undefined);
    expect(aggregate).toMatchObject({ evidenceRefs: [], unavailable: { code: 'no-stable-id' } });
    expect(derived).toMatchObject({ evidenceRefs: [], derivation: { ruleId: 'same-gadget' } });
    expect(manifest.completeness.unavailableEvidenceRefs).toEqual([edgeRefSegmentOf(linkRef('L-none'))]);
    expect((await runVerifier(bytes, suite.publicKeyPem)).exit).toBe(0);
    await suite.rig.stop();
  });
});
