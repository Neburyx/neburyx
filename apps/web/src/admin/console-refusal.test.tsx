import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { clientWith, me, renderApp, source } from '../test-utils.js';

const WORDS = 'You no longer have access to this page.';
const refused = async () => ({ ok: false as const, failure: { code: 'ACCESS_DENIED' as const, message: 'Access denied', retryable: false, traceId: 't' } });

const PAGES: readonly [string, Partial<ApiClient>][] = [
  ['/admin', { getAdminOverview: refused }],
  ['/admin/sources', { getAdminSources: refused }],
  ['/admin/users', { getAdminUsers: refused }],
  ['/admin/audit', { getAdminAudit: refused }],
  ['/admin/query-budgets', { getAdminLimits: refused }],
  ['/admin/ai-privacy', { getAdminSettings: refused }],
  ['/investigations?oversight=1', { listOversightPage: refused }],
  ['/explore/oversight/0198c0de-0000-7000-8000-0000000000f1', { readOversight: refused }],
];

describe('a console page that is refused', () => {
  it.each(PAGES)('says on %s that access to the page ended, and names no source', async (path, reads) => {
    renderApp(path, { ...clientWith({ me: me({ identityMode: 'user_based' }), sources: [source('demo')] }), ...reads });
    const alert = await screen.findByText(WORDS, { exact: false });
    expect(alert.textContent).toBe(`${WORDS} · trace t`);
    expect(document.body.textContent).not.toContain('on this source');
  });
});

describe('a page of a source that is refused', () => {
  it('keeps the words about the source', async () => {
    renderApp('/sources', { ...clientWith({ me: me({ identityMode: 'user_based' }), sources: [source('demo')] }), getSources: refused });
    expect(await screen.findAllByText('You may not do this on this source.', { exact: false })).not.toHaveLength(0);
    expect(screen.queryByText(WORDS, { exact: false })).toBeNull();
  });
});
