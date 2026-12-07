import { describe, expect, it } from 'vitest';
import { SHAPES, analysisRig, link, node, rolesOf } from '../testing/analysis-rig.js';

describe.each(SHAPES)('an analysis over an input that left out a relationship whose end was not read, $name', (s) => {
  const [a, b, c] = ['A', 'B', 'C'].map((id) => node(s.party, id)) as [ReturnType<typeof node>, ReturnType<typeof node>, ReturnType<typeof node>];
  const far = node(s.party, 'F');
  const cycle = [link(s.plainRel, a, b, 'E1'), link(s.plainRel, b, c, 'E2'), link(s.plainRel, c, a, 'E3')];
  const dropped = link(s.plainRel, c, far, 'E4');

  it.each(['find_cycles', 'rank_and_group'] as const)('%s answers partial and names the relationships it could not project, never as complete', async (tool) => {
    const rig = analysisRig({ nodes: [a, b, c], edges: [...cycle, dropped], roles: rolesOf(s) });
    const { result } = await rig.call(tool, tool === 'find_cycles' ? { maxLength: 8 } : {});
    expect(result).toMatchObject({ status: 'partial', omitted: expect.arrayContaining([expect.objectContaining({ code: 'edges-without-end' })]) });
  });

  it.each(['find_cycles', 'rank_and_group'] as const)('%s names no such relationship when every relationship read was projected', async (tool) => {
    const rig = analysisRig({ nodes: [a, b, c], edges: cycle, roles: rolesOf(s) });
    const { result } = await rig.call(tool, tool === 'find_cycles' ? { maxLength: 8 } : {});
    const omitted = (result as { omitted?: readonly { code: string }[] }).omitted ?? [];
    expect(omitted.map((entry) => entry.code)).not.toContain('edges-without-end');
  });
});

const WINDOW = { windowStart: '2026-03-01T00:00:00Z', windowEnd: '2026-03-02T00:00:00Z', minLinks: 2, maxDelaySeconds: 3600 };
const ARGS = { find_cycles: { maxLength: 8 }, rank_and_group: {}, flow_summary: WINDOW, shared_identifiers: {} } as const;

describe.each(SHAPES)('an analysis over an input of entities and no relationship, $name', (s) => {
  const entities = ['A', 'B', 'C'].map((id) => node(s.party, id));

  it.each(Object.keys(ARGS) as (keyof typeof ARGS)[])('%s never answers an exact nothing: partial, naming that no relationship was read', async (tool) => {
    const rig = analysisRig({ nodes: entities, edges: [], roles: rolesOf(s) });
    const { result } = await rig.call(tool, ARGS[tool]);
    expect(result).toMatchObject({ status: 'partial', omitted: expect.arrayContaining([expect.objectContaining({ code: 'no-relationship-read' })]) });
  });
});


describe.each(SHAPES)('an analysis over the input of a run whose widening was cut, $name', (s) => {
  const [a, b, c] = ['A', 'B', 'C'].map((id) => node(s.party, id)) as [ReturnType<typeof node>, ReturnType<typeof node>, ReturnType<typeof node>];
  const cycle = [link(s.plainRel, a, b, 'E1'), link(s.plainRel, b, c, 'E2'), link(s.plainRel, c, a, 'E3')];

  it.each(Object.keys(ARGS) as (keyof typeof ARGS)[])('%s answers partial and names the cut widening, so no count of it reads as exact', async (tool) => {
    const rig = analysisRig({ nodes: [a, b, c], edges: cycle, roles: rolesOf(s), wideningCut: true });
    const { result } = await rig.call(tool, ARGS[tool]);
    expect(result).toMatchObject({ status: 'partial', omitted: expect.arrayContaining([expect.objectContaining({ code: 'widening-cut' })]) });
  });

  it.each(Object.keys(ARGS) as (keyof typeof ARGS)[])('%s names no cut widening when the widening ran whole', async (tool) => {
    const rig = analysisRig({ nodes: [a, b, c], edges: cycle, roles: rolesOf(s) });
    const { result } = await rig.call(tool, ARGS[tool]);
    const omitted = (result as { omitted?: readonly { code: string }[] }).omitted ?? [];
    expect(omitted.map((entry) => entry.code)).not.toContain('widening-cut');
  });
});
