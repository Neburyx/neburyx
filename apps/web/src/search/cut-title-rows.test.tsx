import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { GraphNode, SourceProfile } from '@neburyx/contracts';
import { ResultRow } from './result-row.js';
import { hit, profiled } from './search-test-kit.js';

afterEach(cleanup);

const profile: SourceProfile = profiled('demo');
const type = profile.entityTypes[0];
if (type === undefined) throw new Error('no type');
const titled = (display: Partial<GraphNode['display']>): GraphNode => ({ ...hit('demo', 'W-1'), display: { title: 'Dear claims', type: 'kind-a', ...display } });
const row = (node: GraphNode) => render(<ul><ResultRow node={node} type={type} busy={false} onOpen={() => undefined} /></ul>);

describe('a search result whose title was cut', () => {
  it('ends the title in "…" and carries the label, in its name too', () => {
    row(titled({ truncated: { limit: 1024 } }));
    expect(screen.getByText('Dear claims…')).toBeTruthy();
    expect(screen.getByText('Title cut at 1,024 bytes')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Dear claims…/ })).toBeTruthy();
  });

  it('shows a whole title exactly as before, with no label', () => {
    row(titled({}));
    expect(screen.getByText('Dear claims')).toBeTruthy();
    expect(screen.queryByText(/Title cut/)).toBeNull();
  });
});

describe('a search result whose title the mask built', () => {
  it('shows the title as given and no cut label, whatever a cut fact beside the flag holds', () => {
    row(titled({ title: 'J••• S•••', masked: true, truncated: { limit: 1024 } }));
    expect(screen.getByText('J••• S•••')).toBeTruthy();
    expect(screen.queryByText(/Title cut at/)).toBeNull();
  });
});
