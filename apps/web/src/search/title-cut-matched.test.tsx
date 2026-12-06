import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { GraphNode, SourceProfile } from '@neburyx/contracts';
import { ResultRow } from './result-row.js';
import { hit, profiled } from './search-test-kit.js';

afterEach(cleanup);

const profile: SourceProfile = profiled('demo');
const type = profile.entityTypes[0];
if (type === undefined) throw new Error('no type');
const titled = (title: string, truncated?: { limit: number }): GraphNode => ({ ...hit('demo', 'W-1'), display: { title, type: type.type, ...(truncated === undefined ? {} : { truncated }) } });
const row = (node: GraphNode, searched: string) => render(<ul><ResultRow node={node} type={type} busy={false} searched={searched} onOpen={() => undefined} /></ul>);

describe('a hit whose title was cut', () => {
  it('says "Matched in the first 24 bytes" beside the chip when the searched text is in the kept start', () => {
    row(titled('Yarronent Education & Pa', { limit: 24 }), 'education');
    expect(screen.getByText('Title cut at 24 bytes')).toBeTruthy();
    expect(screen.getByText('Matched in the first 24 bytes')).toBeTruthy();
  });

  it('says nothing about the match when the searched text is not in the kept start, and for a whole title', () => {
    row(titled('Yarronent Education & Pa', { limit: 24 }), 'zzz');
    expect(screen.queryByText(/Matched in the first/)).toBeNull();
    cleanup();
    row(titled('Yarronent Education'), 'education');
    expect(screen.queryByText(/Matched in the first/)).toBeNull();
  });
});
