import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_ANCHORED_SEALS, MAX_LINES_PER_SEAL, MAX_LOG_FILES, MAX_LOG_LINE_BYTES } from './anchor-log.js';
import { MAX_PUBLIC_KEYS } from './seal-proof.js';
import { DEFAULT_SEAL_PAGE_SIZE } from './verify-audit.js';
import { MAX_KEY_FILE_BYTES, VERIFY_AUDIT_EXIT, VERIFY_AUDIT_USAGE, runVerifyAuditCommand } from './verify-audit-command.js';
import { EVENT_PAGE_SIZE } from './event-lines.js';
import { FINDING_CODES } from './verify-findings.js';

const DOCS = fileURLToPath(new URL('../../../docs', import.meta.url));
const PAGE = readFileSync(join(DOCS, 'audit-storage.md'), 'utf8');
const ARCHITECTURE = readFileSync(join(DOCS, 'technical-architecture.md'), 'utf8');
const section = PAGE.slice(PAGE.indexOf('## Checking the trail'), PAGE.indexOf('## What the upgrade costs'));

describe('the section "Checking the trail" of docs/audit-storage.md', () => {
  it('states the usage line of the command', () => {
    expect(section).toContain(VERIFY_AUDIT_USAGE.replace('usage: ', '').trim());
  });

  it('has a row for every flag and every exit code of the command, and states the limits the code has', () => {
    for (const flag of ['--from', '--to', '--public-key', '--log']) expect(section).toContain(`| \`${flag} `);
    for (const exit of Object.values(VERIFY_AUDIT_EXIT)) expect(section).toContain(`| \`${exit}\` |`);
    expect(section).toContain(`up to ${MAX_PUBLIC_KEYS}`);
    expect(section).toContain(`up to ${MAX_LOG_FILES}`);
    expect(section).toContain(`${MAX_KEY_FILE_BYTES / 1024} KiB`);
    expect(section).toContain(`${MAX_LOG_LINE_BYTES / 1024} KiB`);
    expect(section).toContain(`${MAX_ANCHORED_SEALS.toLocaleString('en-US')} different seals`);
    expect(section).toContain(`more than ${MAX_LINES_PER_SEAL} different lines`);
    expect(section).toContain(`${DEFAULT_SEAL_PAGE_SIZE} at a time`);
    expect(section).toContain(`${EVENT_PAGE_SIZE.toLocaleString('en-US')} at a time`);
  });

  it('explains every finding code, and only the codes the code has', () => {
    const rows = [...section.matchAll(/^\| `([a-z-]+)` \|/gmu)].map((match) => match[1]).filter((name) => name !== undefined && name.includes('-'));
    expect(new Set(rows)).toEqual(new Set(FINDING_CODES));
  });

  it('shows the reports that the command writes, word for word', async () => {
    const block = (start: string): string => section.slice(section.indexOf(start), section.indexOf('```', section.indexOf(start))).trimEnd();
    const output = async (result: Parameters<typeof runVerifyAuditCommand>[2]['verify']): Promise<string> => {
      let text = '';
      await runVerifyAuditCommand([], { stdout: { write: (chunk) => void (text += chunk) }, stderr: { write: () => undefined } }, { verify: result });
      return text.trimEnd();
    };
    const passed = await output(() => Promise.resolve({ outcome: 'ok', sealsChecked: 288, firstSeq: 1n, lastSeq: 288n, lastSealHash: Buffer.alloc(32), eventsNotChecked: { seals: 0, months: [] }, signaturesChecked: true, anchorsChecked: true }));
    expect(block('PASS\n')).toBe(passed);
    const failed = await output(() =>
      Promise.resolve({
        outcome: 'findings',
        findings: [{ code: 'events-changed', seq: 12n, windowStartMicros: 1_797_328_800_000_000n, windowEndMicros: 1_797_329_100_000_000n, stored: 4, found: 4 }],
        sealsCheckedBefore: 11,
      }),
    );
    expect(block('FAIL\n')).toBe(failed);
  });

  it('says what a pass does not prove, how to drop a partition and that it writes nothing', () => {
    expect(section).toContain('What a pass does not prove');
    expect(section).toMatch(/`lock_timeout` below 200 ms/);
    expect(section).toMatch(/writes nothing/);
    expect(section).toMatch(/can insert a seal/);
    expect(section).toContain('Someone who controls the signing key, the database and the logs');
    expect(section).toContain('a clock stepped back makes `audit_append` refuse writes');
    expect(section).toContain('openssl pkey');
    expect(section).not.toContain('the last five to six minutes');
    expect(section).toContain('reported as `anchor-missing`');
    expect(section).toContain('end the range (`--to`) at the end of the window of the last seal that the supplied logs hold');
    expect(section).toContain('A seal whose window end is not a time is selected by every range');
    expect(section).toContain('another window end');
    expect(section).toContain('the finding is `anchor-mismatch` of that seal');
    expect(section).toContain('more seals, or more different lines for one seal, than a check takes');
    expect(section).toContain('or with a time at or before 1970, from the first seal, which must then be seal 1');
  });

  it('is linked from the architecture page, whose threat table no longer says the application role has only SELECT', () => {
    expect(ARCHITECTURE).toContain('audit-storage.md#checking-the-trail');
    expect(ARCHITECTURE).not.toContain('App role has `SELECT` only');
  });
});
