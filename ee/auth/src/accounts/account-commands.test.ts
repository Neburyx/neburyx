import type { ExtensionCommandDeployment, IdentityMode } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { accountSubcommands, type OpenAccountService } from './account-commands.js';
import type { AccountOutcome, AccountService } from './account-service.js';

const ID = '0190a000-0000-7000-8000-000000000001';

const deploymentOf = (identityMode: IdentityMode): ExtensionCommandDeployment => ({
  identityMode,
  organization: null,
  sources: [],
  database: { databaseUrl: 'postgres://unused', poolSize: 1, connectionTimeoutMs: 1, statementTimeoutMs: 1, queryTimeoutMs: 1, newId: () => ID, onConnectionError: () => undefined },
  audit: { record: () => Promise.reject(new Error('a command test records nothing')) },
});

async function run(verb: 'disable' | 'enable', args: readonly string[], outcome: AccountOutcome = { kind: 'done', id: ID }, identityMode: IdentityMode = 'user_based') {
  const service: AccountService = { disable: vi.fn().mockResolvedValue(outcome), enable: vi.fn().mockResolvedValue(outcome) };
  const close = vi.fn(() => Promise.resolve());
  const open = vi.fn<OpenAccountService>(() => ({ service, close }));
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const subcommand = accountSubcommands(open).find((candidate) => candidate.name === verb);
  const code = await subcommand?.run(args, { env: {}, io, deployment: deploymentOf(identityMode) });
  return { code, stdout, stderr, service, open, close };
}

describe.each(['disable', 'enable'] as const)('neburyx admin %s', (verb) => {
  it.each([
    [['Sample.Person'], { by: 'name', value: 'Sample.Person' }],
    [['--id', ID], { by: 'id', value: ID }],
    [[`--id=${ID}`], { by: 'id', value: ID }],
    [['--email', 'sample@example.test'], { by: 'email', value: 'sample@example.test' }],
    [['--email', 'ops!pager@example.test'], { by: 'email', value: 'ops!pager@example.test' }],
  ])('names the account from %j, says what it did and closes', async (args, selector) => {
    const { code, stdout, stderr, service, close } = await run(verb, args);

    expect(service[verb]).toHaveBeenCalledExactlyOnceWith(selector);
    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: `account ${ID} is ${verb}d\n`, stderr: '' });
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([
    [[]],
    [['']],
    [['one', 'two']],
    [['one', '--id', ID]],
    [['--id', ID, '--id', ID]],
    [['--email', 'a@example.test', '--id', ID]],
    [['--id', 'not-a-uuid']],
    [['--id']],
    [['   ']],
    [['ab']],
    [['two words']],
    [['--email', 'not-an-address']],
    [['--email', ' ']],
    [['--role', 'viewer', 'one']],
  ])('prints its usage and opens nothing for %j', async (args) => {
    const { code, stderr, open } = await run(verb, args);

    expect(code).toBe(2);
    expect(stderr).toBe(`usage: neburyx admin ${verb} <sign-in name> | --id <account id> | --email <address>\n`);
    expect(open).not.toHaveBeenCalled();
  });

  it('refuses a deployment with no sign-in mode, opening nothing', async () => {
    const { code, stderr, open } = await run(verb, ['sample.person'], undefined, 'none');

    expect({ code, stderr }).toEqual({ code: 1, stderr: 'accounts need auth.mode to be set in the mapping file\n' });
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    [{ kind: 'not-found' }, 'no account matches\n'],
    [{ kind: 'unchanged' }, verb === 'disable' ? 'the account is already disabled\n' : 'the account is already active\n'],
    [{ kind: 'break-glass' }, `the break-glass account cannot be ${verb}d here\n`],
    [{ kind: 'seeded' }, `the built-in local user cannot be ${verb}d\n`],
    [{ kind: 'last-administrator' }, 'this is the last active Administrator, so the account stays active\n'],
    [{ kind: 'name-taken' }, 'another active account has this sign-in name, so the account stays disabled\n'],
    [{ kind: 'name-invited' }, 'an open invite holds this sign-in name, so the account stays disabled\n'],
  ] as const)('says why when the outcome is %o', async (outcome, sentence) => {
    const { code, stdout, stderr, close } = await run(verb, ['sample.person'], outcome);

    expect({ code, stdout, stderr }).toEqual({ code: 1, stdout: '', stderr: sentence });
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('a disable that revokes an invite', () => {
  it.each([
    [{ kind: 'done', id: ID, inviteId: 'invite-id' }, `account ${ID} is disabled and invite invite-id is revoked\n`],
    [{ kind: 'invite-revoked', inviteId: 'invite-id' }, 'invite invite-id is revoked\n'],
  ] as const)('says so and exits 0 when the outcome is %o', async (outcome, sentences) => {
    const { code, stdout, stderr } = await run('disable', ['sample.person'], outcome);

    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: sentences, stderr: '' });
  });
});

describe('a selector that matches several accounts', () => {
  const lastChanged = new Date('2026-01-02T03:04:05Z');
  const outcome: AccountOutcome = {
    kind: 'ambiguous',
    candidates: [
      { id: ID, displayName: 'First Sample', status: 'active', lastChanged },
      { id: '0190a000-0000-7000-8000-000000000002', displayName: 'Second\u001b[31m\nSample', status: 'disabled', lastChanged },
    ],
  };

  it('lists ids and display names only for an email address, with no control character', async () => {
    const { code, stderr } = await run('disable', ['--email', 'shared@example.test'], outcome);

    expect(code).toBe(1);
    expect(stderr).toBe(`several accounts match; name one with --id\n  ${ID}  First Sample\n  0190a000-0000-7000-8000-000000000002  Second [31m Sample\n`);
  });

  it('adds when a disabled account last changed for a sign-in name', async () => {
    const { stderr } = await run('enable', ['sample.person'], outcome);

    expect(stderr).toContain(`  ${ID}  First Sample\n`);
    expect(stderr).toContain('Sample  (Last changed 2026-01-02T03:04:05.000Z)\n');
  });
});

describe('a change the database did not confirm', () => {
  it('exits 1 and says it may or may not have been made', async () => {
    const { code, stdout, stderr } = await run('disable', ['sample.person'], { kind: 'unconfirmed' });

    expect({ code, stdout, stderr }).toEqual({ code: 1, stdout: '', stderr: 'the database did not confirm the change, so it may or may not have been made; run the command again to find out\n' });
  });
});

describe('a service that fails', () => {
  it('is closed and left for the command runner to report', async () => {
    const close = vi.fn(() => Promise.resolve());
    const failing: AccountService = { disable: () => Promise.reject(new Error('broken')), enable: () => Promise.reject(new Error('broken')) };
    const [disable] = accountSubcommands(() => ({ service: failing, close }));
    const io = { stdout: { write: () => true }, stderr: { write: () => true } };

    await expect(disable?.run(['sample.person'], { env: {}, io, deployment: deploymentOf('sso') })).rejects.toThrow('broken');
    expect(close).toHaveBeenCalledOnce();
  });
});
