import { describe, expect, it } from 'vitest';
import { testProfile } from '../dev/test-profile.js';
import { elementKey } from '../state/keys.js';
import { node } from '../state/test-data.js';
import type { LoadedGraph } from '../state/loaded-graph.js';
import type { GraphNode } from '@neburyx/contracts';
import { describeWalked } from './walk.js';

const graphOf = (nodes: GraphNode[]): LoadedGraph => ({ nodes, edges: [], entities: { value: nodes.length, quality: 'exact', scope: 'loaded' }, relationships: { value: 0, quality: 'exact', scope: 'loaded' } });

describe('the walk description of a node whose title was cut', () => {
  it('speaks the start of the title with its ellipsis and the label, never a whole title', () => {
    const cutNode: GraphNode = { ...node('a', 'n1'), display: { title: 'Dear claims', type: 'type-a', truncated: { limit: 1024 } } };
    const text = describeWalked(graphOf([cutNode]), testProfile(), new Set(), elementKey(cutNode.ref));
    expect(text).toBe('Dear claims…, title cut at 1,024 bytes, type-a');
  });
});
