import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { GraphNode, SourceProfile } from '@neburyx/contracts';
import { ResultRow } from './result-row.js';
import { hit, profiled } from './search-test-kit.js';

afterEach(cleanup);

const profile: SourceProfile = profiled('demo');
const base = profile.entityTypes[0];
if (base === undefined) throw new Error('no type');
const type: SourceProfile['entityTypes'][number] = { ...base, keyProperties: ['note'], stateProperty: null };
const row = (node: GraphNode, searched: string) => render(<ul><ResultRow node={node} type={type} busy={false} searched={searched} prefixMatch={{ ref: node.ref, matchedProperties: ['note'], mode: 'prefix' }} onOpen={() => undefined} /></ul>);

describe('where a search says it matched in the kept start', () => {
  it('never says it on a hit whose title was cut, even when the searched text is in the kept start: the match came from an indexed property, not the title', () => {
    row({ ...hit('demo', 'W-1'), display: { title: 'Yarronent Education & Pa', type: type.type, truncated: { limit: 24 } } }, 'education');
    expect(screen.getByText('Title cut at 24 bytes')).toBeTruthy();
    expect(screen.queryByText(/Matched in the first/)).toBeNull();
  });

  it('still says it on a cut detail property that holds the searched text', () => {
    row({ ...hit('demo', 'W-1'), properties: [{ key: 'note', value: 'Dear claims team', dataClass: 'text', masked: false, truncated: { limit: 1024 } }] }, 'Dear claims');
    expect(screen.getByText('Matched in the first 1,024 bytes')).toBeTruthy();
  });
});
