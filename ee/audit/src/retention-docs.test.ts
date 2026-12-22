import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PAGE = readFileSync(fileURLToPath(new URL('../../../docs/audit-storage.md', import.meta.url)), 'utf8');
const SECTION = PAGE.slice(PAGE.indexOf('## Retention'), PAGE.indexOf('## Going back'));

describe('the retention section of docs/audit-storage.md', () => {
  it('says what each state of auditRetention in /readyz means', () => {
    expect(SECTION).toContain('auditRetention');
    for (const state of ['`ok`', '`blocked`', '`off`', '`unknown`']) expect(SECTION).toContain(state);
  });

  it('names both signature settings, the three things an event says and what the signing date gives up', () => {
    for (const words of ['`NEBURYX_AUDIT_EARLIER_PUBLIC_KEY_FILES`', '`NEBURYX_AUDIT_SIGNED_FROM`', '`checked`', '`not-checked-signing-date`', '`not-checked-no-key`', 'What the date gives up']) expect(SECTION).toContain(words);
  });
});
