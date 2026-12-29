import { randomBytes } from 'node:crypto';
import { errorResponseSchema, meResponseSchema, openedLinkSchema } from '@neburyx/contracts';
import { totpCode, totpStepAt } from '@neburyx/ee-auth/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { docker, dockerStream } from '../image/docker.js';
import { cookieOf, factsOf, fromBase32, inviteLink, joinAndSignIn, Operator, PASSWORD, proofHeaders, READY_TIMEOUT_MS, sender, signIn, type Person, type Reply, type Role, type Send } from '../testing/compose-operator.js';
import { identityBlock } from '../testing/identity-guide.js';
import { planImages } from './image-plan.js';
import { freePort, repository } from './stack.js';

const images = planImages(process.env, { image: 'neburyx-identity-guide-test', tag: `i-${randomBytes(3).toString('hex')}` });
const STACK_TEST_TIMEOUT_MS = 900_000;
const HOST_NAME = 'neburyx.example.test';

beforeAll(async () => {
  if (images.built) await dockerStream(['build', '-f', 'deploy/docker/Dockerfile', '-t', `${images.image}:${images.tag}`, '.'], repository);
});

afterAll(async () => {
  if (images.built) await docker(['rmi', '-f', `${images.image}:${images.tag}`]);
});

const JORDAN = { name: 'jordan.example', displayName: 'Jordan Example' };
const SAM = { name: 'sam.example', displayName: 'Sam Example' };
const ALEX = { name: 'alex.example', displayName: 'Alex Example' };

const forPerson = (command: string, person: Person, role: Role = 'administrator'): string =>
  command.replace(JORDAN.displayName, person.displayName).replace(JORDAN.name, person.name).replace('--role administrator', `--role ${role}`);

const settingsOf = (more: Readonly<Record<string, string>>): Record<string, string> => ({ NEBURYX_IMAGE: images.image, NEBURYX_TAG: images.tag, ...more });

/** The mapping with no source, and the guide's sign-in blocks with the ports of this run. */
function writeMapping(operator: Operator, block: string): void {
  operator.write('config/neburyx.yaml', `sources: []\n${block}\n`);
}

/** The invite page's first request: what an invite link opens, without using it. */
async function opening(send: Send, origin: URL, link: string): Promise<Reply> {
  const headers = proofHeaders(origin, await factsOf(send));
  return send('/v1/auth/local/links/redeem', { method: 'POST', headers, body: { token: new URLSearchParams(new URL(link).hash.slice(1)).get('t') } });
}

const recoveryLink = (output: string, origin: URL): string => {
  const link = output.split('\n').find((line) => line.includes('/recover#t='))?.trim() ?? '';
  expect(link.startsWith(`${origin.origin}/recover#t=`), output).toBe(true);
  return link;
};

/** A new authenticator for an account, as the page of a recovery link will ask the server for it: the link, then the password and a code of the new key. */
async function replaceAuthenticator(send: Send, origin: URL, link: string): Promise<{ readonly key: string; readonly step: number }> {
  const headers = proofHeaders(origin, await factsOf(send));
  const post = (body: unknown) => send('/v1/auth/local/links/redeem', { method: 'POST', headers, body });
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get('t');
  const opened = openedLinkSchema.parse(JSON.parse((await post({ token })).body));
  if (opened.purpose !== 'mfa_reset') throw new Error(`a link for ${opened.purpose}`);
  const step = totpStepAt(new Date());
  const finished = await post({ token, currentPassword: PASSWORD, code: totpCode(fromBase32(opened.authenticator.key), step), ticket: opened.ticket });
  expect(finished.status, finished.body).toBeLessThan(300);
  return { key: opened.authenticator.key, step };
}

/** A command of the guide that the application refuses, with what it says. */
async function refusalOf(operator: Operator, command: string): Promise<string> {
  const failure = await operator.run(command).then(
    () => undefined,
    (error: unknown) => String(error),
  );
  if (failure === undefined) throw new Error(`the command was not refused: ${command}`);
  return failure;
}

const operators: Operator[] = [];

afterAll(async () => {
  for (const operator of operators) await operator.destroy();
});

describe('docs/identity.md over loopback', () => {
  it('turns sign-in on before the first start, invites the first Administrator, who joins and signs in', async () => {
    const port = await freePort();
    const origin = new URL(`http://localhost:${port}`);
    const operator = new Operator(settingsOf({ NEBURYX_PORT: String(port) }));
    operators.push(operator);
    await operator.run(identityBlock('key'));
    writeMapping(operator, identityBlock('mapping-loopback').replace('http://localhost:8080', origin.origin));

    await operator.run(identityBlock('start'));
    const link = inviteLink(await operator.run(identityBlock('invite')));

    const send = sender(origin, port);
    const jordan = await joinAndSignIn(send, origin, link, JORDAN, 'administrator');
    const other = sender(new URL(`http://127.0.0.1:${port}`), port);
    expect((await other('/v1/auth/sign-in')).status, 'another name than the public address').toBe(403);

    // the accounts: the only Administrator stays, a second person is stopped, let back in, then given another role
    expect(await refusalOf(operator, identityBlock('disable'))).toContain('this is the last active Administrator');
    expect((await send('/v1/me', { headers: { cookie: jordan.session } })).status, 'after the refusal').toBe(200);
    const seen = inviteLink(await operator.run(forPerson(identityBlock('invite'), ALEX, 'investigator')));
    expect((await opening(send, origin, seen)).status, 'the invite before it is revoked').toBe(200);
    expect(await operator.run(forPerson(identityBlock('disable'), ALEX))).toMatch(/invite \S+ is revoked/);
    expect((await opening(send, origin, seen)).status, 'the invite once revoked').toBe(404);
    const alex = await joinAndSignIn(send, origin, inviteLink(await operator.run(forPerson(identityBlock('invite'), ALEX, 'investigator'))), ALEX, 'investigator');
    const asAlex = (session: string) => send('/v1/me', { headers: { cookie: session } });
    expect(await operator.run(forPerson(identityBlock('disable'), ALEX))).toMatch(/account \S+ is disabled/);
    expect((await asAlex(alex.session)).status, 'a sign-in of a disabled person').toBe(401);
    await operator.run(forPerson(identityBlock('enable'), ALEX));
    expect((await asAlex(alex.session)).status, 'enabling gives no sign-in back').toBe(401);
    await vi.waitFor(() => expect(totpStepAt(new Date())).toBeGreaterThan(alex.step), { timeout: READY_TIMEOUT_MS * 2, interval: 1_000 });
    const back = await signIn(send, origin, ALEX, () => totpCode(fromBase32(alex.key), totpStepAt(new Date())));
    expect(back.status, back.body).toBe(204);
    const again = await asAlex(cookieOf(back, 'nbx_session'));
    expect(meResponseSchema.parse(JSON.parse(again.body)).principal.id, 'the same account').toBe(alex.id);

    const forgotten = recoveryLink(await operator.run(forPerson(identityBlock('recover-password'), ALEX)), origin);
    expect((await asAlex(cookieOf(back, 'nbx_session'))).status, 'a sign-in from before the recovery link').toBe(401);
    const offered = await opening(send, origin, forgotten);
    expect(openedLinkSchema.parse(JSON.parse(offered.body)).purpose, offered.body).toBe('password_reset');
    const last = totpStepAt(new Date());
    await vi.waitFor(() => expect(totpStepAt(new Date())).toBeGreaterThan(last), { timeout: READY_TIMEOUT_MS * 2, interval: 1_000 });
    const unchanged = await signIn(send, origin, ALEX, () => totpCode(fromBase32(alex.key), totpStepAt(new Date())));
    expect(unchanged.status, 'the old factors until the link is used').toBe(204);

    await operator.run(forPerson(identityBlock('disable'), ALEX));
    // enabled again, so that the answer is about the link and not about a disabled account
    await operator.run(forPerson(identityBlock('enable'), ALEX));
    expect((await opening(send, origin, forgotten)).status, 'the recovery link after a disable').toBe(404);
    await operator.run(forPerson(identityBlock('disable'), ALEX));
    const viewer = await joinAndSignIn(send, origin, inviteLink(await operator.run(forPerson(identityBlock('invite'), ALEX, 'viewer'))), ALEX, 'viewer');
    expect(viewer.id, 'a new account').not.toBe(alex.id);

    // the key is lost: a code never used before is now refused, and the guide's way back ends signed in
    operator.write('source.env', operator.read('source.env').toString('utf8').replace(/^NEBURYX_TOTP_KEY=.*\n/m, ''), 0o600);
    await operator.run(identityBlock('key'));
    await operator.run(identityBlock('restart'));
    await vi.waitFor(() => expect(totpStepAt(new Date())).toBeGreaterThan(jordan.step), { timeout: READY_TIMEOUT_MS * 2, interval: 1_000 });
    const refused = await signIn(send, origin, JORDAN, () => totpCode(fromBase32(jordan.key), totpStepAt(new Date())));
    expect(errorResponseSchema.parse(JSON.parse(refused.body)).error, refused.body).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'sign-in-failed' } });
    expect(refused.headers['set-cookie'] ?? []).not.toEqual(expect.arrayContaining([expect.stringMatching(/^nbx_session=[^;]+/)]));

    const replacement = inviteLink(await operator.run(forPerson(identityBlock('invite'), SAM)));
    await joinAndSignIn(send, origin, replacement, SAM, 'administrator');
    const meWith = (session: string) => send('/v1/me', { headers: { cookie: session } });
    expect((await meWith(jordan.session)).status, 'a sign-in from before the key was lost').toBe(200);
    // the link keeps the account: its authenticator is replaced with no use of the lost key
    const lost = recoveryLink(await operator.run(identityBlock('recover-authenticator')), origin);
    expect((await meWith(jordan.session)).status, 'that sign-in once a recovery link is issued').toBe(401);
    const replaced = await replaceAuthenticator(send, origin, lost);
    await vi.waitFor(() => expect(totpStepAt(new Date())).toBeGreaterThan(replaced.step), { timeout: READY_TIMEOUT_MS * 2, interval: 1_000 });
    const recovered = await signIn(send, origin, JORDAN, () => totpCode(fromBase32(replaced.key), totpStepAt(new Date())));
    expect(recovered.status, recovered.body).toBe(204);
    const session = cookieOf(recovered, 'nbx_session');
    expect(meResponseSchema.parse(JSON.parse((await meWith(session)).body)).principal.id, 'the same account').toBe(jordan.id);
    await operator.run(identityBlock('disable'));
    expect((await meWith(session)).status, 'the same sign-in once the account is disabled').toBe(401);
    await joinAndSignIn(send, origin, inviteLink(await operator.run(identityBlock('invite'))), JORDAN, 'administrator');
  }, STACK_TEST_TIMEOUT_MS);
});

describe('docs/identity.md with TLS at a reverse proxy', () => {
  it('makes the certificates, adds the proxy and signs the first Administrator in through it', async () => {
    const port = await freePort();
    const tlsPort = await freePort();
    const origin = new URL(`https://${HOST_NAME}:${tlsPort}`);
    const operator = new Operator(settingsOf({ NEBURYX_PORT: String(port), NEBURYX_TLS_PORT: String(tlsPort) }));
    operators.push(operator);
    await operator.run(identityBlock('key'));
    await operator.run(identityBlock('tls-folder'));
    await operator.run(identityBlock('certificates'));
    operator.write('tls/nginx.conf', `${identityBlock('nginx')}\n`);
    operator.write('compose.tls.yaml', `${identityBlock('compose-tls')}\n`);
    await operator.run(identityBlock('compose-file'));
    writeMapping(operator, identityBlock('mapping-tls').replace(`https://${HOST_NAME}`, origin.origin));

    expect(await operator.run(identityBlock('services'))).toMatch(/^proxy$/m);
    await operator.run(identityBlock('start'));
    const link = inviteLink(await operator.run(identityBlock('invite')));

    const authority = operator.read('tls/ca.pem');
    const send = sender(origin, tlsPort, authority);
    await joinAndSignIn(send, origin, link, JORDAN, 'administrator');

    await expect(sender(origin, tlsPort)('/healthz'), 'the certificate is checked, not trusted by chance').rejects.toThrow(/certificate|issuer|self.signed/i);
    const elsewhere = sender(new URL(`https://elsewhere.example.test:${tlsPort}`), tlsPort, authority);
    await expect(elsewhere('/healthz'), 'the certificate is for one name').rejects.toThrow(/altnames|does not match/i);
    const beside = sender(new URL(`http://${origin.host}`), port);
    expect((await beside('/v1/auth/sign-in')).status, 'the application reached around the proxy').toBe(403);
    expect((await beside('/v1/auth/sign-in', { headers: { 'x-forwarded-proto': 'https' } })).status, 'a claim of TLS from an address that is not the proxy').toBe(403);
  }, STACK_TEST_TIMEOUT_MS);
});
