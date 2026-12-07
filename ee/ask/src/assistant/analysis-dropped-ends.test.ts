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
