import { MAX_LINK_ADDRESS_LENGTH, signedLinkSchema, type ExtensionCommandDeployment, type IdentityMode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createLinkCommand } from './link-command.js';
import { checkSignedLink } from './signed-link.js';

const SECRET = Buffer.from('synthetic-example-secret-32-byte');
const VARIABLE = 'NEBURYX_LINK_SECRET';
const ORIGIN = 'https://neburyx.example.test';
const NOW = new Date('2026-01-01T00:00:00Z');
const PARTS = ['demo', 'widget', 'W-1'];

const deploymentOf = (identityMode: IdentityMode = 'sso', signIn: ExtensionCommandDeployment['signIn'] = { publicOrigin: ORIGIN, links: { secretEnv: VARIABLE } }): ExtensionCommandDeployment => ({
  identityMode,
  organization: null,
  ...(signIn === undefined ? {} : { signIn }),
  sources: [{ id: 'demo', entityTypes: ['widget', 'gizmo'] }],
  database: { databaseUrl: 'postgres://unused', poolSize: 1, connectionTimeoutMs: 1, statementTimeoutMs: 1, queryTimeoutMs: 1, newId: () => '0190a000-0000-7000-8000-000000000001', onConnectionError: () => undefined },
  audit: { record: () => Promise.reject(new Error('the command records nothing')) },
});

async function run(args: readonly string[], deployment = deploymentOf(), env: Readonly<Record<string, string>> = { [VARIABLE]: SECRET.toString('base64') }) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const code = await createLinkCommand(() => NOW).run(args, env, io, deployment);
  return { code, stdout, stderr };
}

/** The parts of a printed address, as a reader decodes them. */
function partsOf(address: string) {
  const url = new URL(address);
  const [, sourceId, , entityType, stableId] = url.pathname.split('/').map((segment) => decodeURIComponent(segment).replace(/^~(?=~|\.\.?$)/, ''));
  return signedLinkSchema.parse({ sourceId, entityType, stableId, ...Object.fromEntries(url.search.slice(1).split('&').map((pair) => pair.split('=').map(decodeURIComponent))) });
}

const later = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1000);

describe('neburyx link', () => {
  it('prints one line with the signed address on the public origin, which runs out 24 hours from now', async () => {
    const result = await run(PARTS);
    expect([result.code, result.stderr]).toEqual([0, '']);
    expect(result.stdout).toMatch(/^https:\/\/neburyx\.example\.test\/demo\/entity\/widget\/W-1\?expires=1767312000&signature=[A-Za-z0-9_-]{43}\n$/);
    const link = partsOf(result.stdout.trim());
    expect(checkSignedLink(link, SECRET, later(86_399))).toBe('accepted');
    expect(checkSignedLink(link, SECRET, later(86_400))).toBe('expired');
  });

  it.each([
    ['1', 3600],
    ['8760', 31_536_000],
  ])('expires the link %s hours from now when asked', async (hours, seconds) => {
    const link = partsOf((await run([...PARTS, '--expires-in', hours])).stdout.trim());
    expect(link.expires).toBe(String(NOW.getTime() / 1000 + seconds));
  });

  it.each(['A/1', 'a.b', '..', '~x', 'a+b', 'a b', 'Zoë %2F?#'])('signs the ID %s and the case reference so that the check accepts what is printed', async (stableId) => {
    const result = await run(['demo', 'widget', stableId, '--case-ref', stableId]);
    const link = partsOf(result.stdout.trim());
    expect([link.stableId, link.caseRef]).toEqual([stableId, stableId]);
    expect(checkSignedLink(link, SECRET, NOW)).toBe('accepted');
  });

  interface Refused {
    readonly what: string;
    readonly args?: readonly string[];
    readonly deployment?: ExtensionCommandDeployment;
    readonly env?: Readonly<Record<string, string>>;
  }
  const refused: readonly Refused[] = [
    { what: 'no sign-in mode', deployment: deploymentOf('none', undefined) },
    { what: 'no links block', deployment: deploymentOf('sso', { publicOrigin: ORIGIN }) },
    { what: 'an unset secret', env: {} },
    { what: 'a short secret', env: { [VARIABLE]: Buffer.from('short').toString('base64') } },
    { what: 'no public address', deployment: deploymentOf('sso', { links: { secretEnv: VARIABLE } }) },
    { what: 'an unknown source', args: ['other', 'widget', 'W-1'] },
    { what: 'an unknown entity type', args: ['demo', 'sprocket', 'W-1'] },
    { what: 'an ID with a control character', args: ['demo', 'widget', 'a\u0001'] },
    { what: 'an ID too long for a path', args: ['demo', 'widget', 'a'.repeat(401)] },
    { what: 'an empty ID', args: ['demo', 'widget', ''] },
    { what: 'half a surrogate pair in an ID', args: ['demo', 'widget', 'a\ud800'] },
    { what: 'half a surrogate pair in a case reference', args: [...PARTS, '--case-ref', '\udc00'] },
    { what: 'an empty case reference', args: [...PARTS, '--case-ref', ''] },
    { what: 'a case reference of 101 characters', args: [...PARTS, '--case-ref', 'a'.repeat(101)] },
    ...['0', '-1', '1.5', '8761', '024', 'soon', ''].map((hours) => ({ what: `${JSON.stringify(hours)} hours`, args: [...PARTS, `--expires-in=${hours}`] })),
  ];

  it.each(refused)('prints nothing and says why for $what', async ({ args = PARTS, deployment, env }) => {
    const result = await run(args, deployment, env);
    expect([result.code, result.stdout]).toEqual([1, '']);
    expect(result.stderr).toMatch(/^[^\n]+\n$/);
    expect(result.stderr).not.toContain(SECRET.toString('base64'));
    expect(result.stderr).not.toContain('signature=');
  });

  it('prints an address as long as the reader takes, and refuses one a character longer', async () => {
    const withOrigin = (origin: string) => run(PARTS, deploymentOf('sso', { publicOrigin: origin, links: { secretEnv: VARIABLE } }));
    const spare = MAX_LINK_ADDRESS_LENGTH - (await run(PARTS)).stdout.trim().length;
    const longest = `https://${'a'.repeat(spare)}${ORIGIN.slice('https://'.length)}`;
    expect((await withOrigin(longest)).stdout.trim()).toHaveLength(MAX_LINK_ADDRESS_LENGTH);
    const result = await withOrigin(`${longest}a`);
    expect([result.code, result.stdout, result.stderr]).toEqual([1, '', `the link would be longer than ${String(MAX_LINK_ADDRESS_LENGTH)} characters\n`]);
  });

  it.each([[[]], [['demo', 'widget']], [[...PARTS, 'more']], [[...PARTS, '--forever']], [[...PARTS, '--case-ref']]])('answers the wrong arguments %j with its usage', async (args) => {
    const result = await run(args);
    expect([result.code, result.stdout]).toEqual([2, '']);
    expect(result.stderr).toContain('usage: neburyx link <source>');
  });
});
