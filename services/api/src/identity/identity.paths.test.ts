import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { rows } from '../testing/database.js';
import { freePort, installApp } from '../testing/installed-app.js';
import { keycloakClient, keycloakUser, startKeycloak, type KeycloakRealm } from '../testing/keycloak.js';
import { baseSource } from '../testing/mapping.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { codeAt } from '../testing/sign-in-rig.js';
import { exportDirectory, webRoot } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT, USER_BASED } from '../testing/totp-key.js';
import { totpStepAt } from '@neburyx/ee-auth/testing';

const BUILT_WEB = fileURLToPath(new URL('../../../../apps/web/dist', import.meta.url));
const CLIENT = keycloakClient('neburyx');
const INES = keycloakUser('ines', 'neburyx-investigators');
const NORA = keycloakUser('nora', 'another-team');
const ADDIE = keycloakUser('addie', 'neburyx-administrators');
const REALM: KeycloakRealm = { name: 'paths', clients: [CLIENT], users: [INES, NORA, ADDIE] };
const PASSWORD = 'a synthetic passphrase that nobody uses';
const ADA = { login: 'ada.example', name: 'Ada Example' };
const WAIT = { timeout: 30_000 };
/** A source nothing answers at: these paths read none, and a person needs a grant on one to reach the workspace. */
const SOURCE = baseSource();
const SOURCE_LOGIN = { DEMO_USER: 'synthetic', DEMO_PASSWORD: 'synthetic' };
const NO_SOURCE = 'Signed in · no source access';
const LINKS = { secret_env: 'LINK_SECRET' };
const LINK_SECRET = { LINK_SECRET: Buffer.alloc(32, 'synthetic').toString('base64') };
const LINKED = ['link', 'demo', 'node_a', 'A/1', '--case-ref', 'REF 1'];

const folder = mkdtempSync(join(tmpdir(), 'paths-test-'));
const stoppers: Array<() => Promise<void>> = [];
let postgres: TestPostgres | undefined;
let keycloak: Awaited<ReturnType<typeof startKeycloak>> | undefined;
let browser: Browser | undefined;
let port: number;
let ending = false;
let current = 0;

beforeAll(async () => {
  port = await freePort();
  postgres = await startPostgres();
  const chrome = process.env['NEBURYX_UX_CHROME'];
  browser = await chromium.launch(chrome === undefined ? {} : { executablePath: chrome });
});
beforeEach(() => {
  ending = false;
  current += 1;
});
afterEach(async () => {
  ending = true;
  for (const stop of [...stoppers].reverse()) {
    await stop();
    stoppers.splice(stoppers.indexOf(stop), 1);
  }
});
afterAll(async () => {
  const steps: Array<() => unknown> = [...stoppers.splice(0).reverse(), () => browser?.close(), () => keycloak?.stop(), () => postgres?.stop(), ...[webRoot, dirname(exportDirectory), folder].map((path) => () => rmSync(path, { recursive: true, force: true }))];
  const failed: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failed.push(error);
    }
  }
  if (failed.length > 0) throw new AggregateError(failed, 'the test left something behind');
});

/** What a page asks for a link: its checks that were answered, and the bodies of its opens. */
function watchingLink(page: Page) {
  const checks: Promise<{ readonly asked: unknown; readonly answered: unknown }>[] = [];
  const opens: unknown[] = [];
  const order: ('checked' | 'opened')[] = [];
  // a check the page gave up, as one is when masking comes on while it runs, never finishes and has no answer
  page.on('requestfinished', (request) => {
    if (new URL(request.url()).pathname !== '/v1/auth/links/verify') return;
    order.push('checked');
    checks.push(request.response().then(async (response) => ({ asked: request.postDataJSON(), answered: await response?.json() })));
  });
  page.on('request', (request) => void (request.method() === 'POST' && new URL(request.url()).pathname === '/v1/investigations' && (opens.push(request.postDataJSON()), order.push('opened'))));
  return { checks, opens, order };
}

/** The source answers nothing, so a link whose check accepted it ends on the page of a failed open, at the address followed. */
async function arrivesAtLink(page: Page, link: string, asked: ReturnType<typeof watchingLink>): Promise<void> {
  await browserExpect(heading(page, 'The link could not be opened')).toBeVisible();
  expect(page.url()).toBe(link);
  const [, sourceId, entityType, stableId, , caseRef] = LINKED;
  const { searchParams } = new URL(link);
  const checks = await Promise.all(asked.checks);
  expect(checks.length).toBeGreaterThan(0);
  for (const check of checks) expect(check).toEqual({ asked: { sourceId, entityType, stableId, caseRef, expires: searchParams.get('expires'), signature: searchParams.get('signature') }, answered: { outcome: 'accepted' } });
  // nothing is opened before a check was answered, and no open is of anything but what was checked
  expect(asked.order[0]).toBe('checked');
  for (const open of asked.opens) expect(open).toMatchObject({ sourceId, entity: { sourceId, entityType, stableId }, caseRef });
  // the policy masks for every role, so the open that counts is the masked one
  expect(asked.opens.at(-1)).toEqual({ sourceId, entity: { sourceId, entityType, stableId }, caseRef, mask: true });
}

const linkNotice = (page: Page) => page.getByText('Sign in to open this link.');

/** The application of an installation, as an operator runs it, serving the built web client. */
async function installation(name: string, auth: Record<string, unknown> | undefined, environment: Readonly<Record<string, string>>) {
  if (postgres === undefined) throw new Error('the installation is made inside a test');
  const mine = current;
  const file = join(folder, `${name}.yaml`);
  // signed links are refused where nobody signs in
  const signed = auth === undefined ? {} : { links: LINKS };
  writeFileSync(file, stringify({ sources: [SOURCE], auth, ...signed, server: { public_url: `http://localhost:${port}` } }));
  const owner = { register: (stop: () => Promise<void>) => void stoppers.push(stop), mayStart: () => !ending && mine === current };
  return installApp({ folder, port, database: await postgres.newDatabase(), mappingFile: file, environment: { ...SOURCE_LOGIN, ...LINK_SECRET, ...environment }, webFiles: BUILT_WEB, owner });
}

async function newPage(): Promise<Page> {
  if (browser === undefined) throw new Error('the browser is used inside a test');
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.setDefaultTimeout(WAIT.timeout);
  return page;
}

const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { level: 1, name });
const signOutOf = async (page: Page, person: string) => {
  await page.getByRole('region', { name: 'Identity' }).getByRole('button', { name: new RegExp(person) }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
};

/** The console's pages, by address and by the name its navigation gives each. */
const CONSOLE = [
  { path: '/admin', name: 'Overview' },
  { path: '/admin/sources', name: 'Sources' },
  { path: '/admin/users', name: 'Users and access' },
  { path: '/admin/audit', name: 'Audit log' },
  { path: '/admin/query-budgets', name: 'Query budgets' },
  { path: '/admin/ai-privacy', name: 'AI and privacy' },
] as const;
/** An oversight view, of an investigation there is none of: a person who may not have the console is told the same for every one. */
const OVERSIGHT = '/explore/oversight/00000000-0000-4000-8000-000000000000';
const EVERYONE = '/investigations?oversight=1';

const administration = (page: Page) => page.getByRole('navigation', { name: 'Administration' });
const consoleData = (url: URL) => url.pathname.startsWith('/v1/admin') || url.pathname.endsWith('/oversight') || url.searchParams.get('oversight') === 'true';

/** The console's data as it reaches the page: every answered read of it. */
function receivedConsoleData(page: Page): string[] {
  const received: string[] = [];
  page.on('response', (response) => void (consoleData(new URL(response.url())) && response.ok() && received.push(response.url())));
  return received;
}

/** Opens every console address, each of which has nothing of the console for this person. */
async function opensNoConsole(page: Page, origin: string): Promise<void> {
  const received = receivedConsoleData(page);
  for (const path of [...CONSOLE.map((entry) => entry.path), OVERSIGHT]) {
    await page.goto(`${origin}${path}`);
    await browserExpect(heading(page, 'Page not found')).toBeVisible();
    await browserExpect(administration(page)).toHaveCount(0);
  }
  await page.goto(`${origin}${EVERYONE}`);
  await browserExpect(heading(page, 'Investigations')).toBeVisible();
  await browserExpect(page.getByRole('button', { name: 'Oversight (Administrator)' })).toHaveCount(0);
  await browserExpect(administration(page)).toHaveCount(0);
  expect(received).toEqual([]);
}

/** A person who is an Administrator is made one no longer on each console page, then opens every address as an Investigator and as a Viewer. */
async function losesTheConsole(page: Page, origin: string, setRole: (role: 'administrator' | 'investigator' | 'viewer') => Promise<unknown>): Promise<void> {
  for (const [number, { path }] of CONSOLE.entries()) {
    const next = CONSOLE[(number + 1) % CONSOLE.length] ?? CONSOLE[0];
    await setRole('administrator');
    await page.goto(`${origin}${path}`);
    await browserExpect(administration(page)).toBeVisible();
    await browserExpect(page.getByRole('alert')).toHaveCount(0);
    await setRole('investigator');
    const received = receivedConsoleData(page);
    await administration(page).getByRole('link', { name: next.name, exact: true }).click();
    await browserExpect(page.getByRole('alert').filter({ hasText: 'You no longer have access to this page.' })).toBeVisible();
    await browserExpect(administration(page)).toHaveCount(0);
    expect(received, path).toEqual([]);
    page.removeAllListeners('response');
  }
  for (const role of ['investigator', 'viewer'] as const) {
    await setRole(role);
    await opensNoConsole(page, origin);
    page.removeAllListeners('response');
  }
}

describe('with no sign-in, in a real browser', () => {
  it('shows the local workspace user nothing of the console at any of its addresses', async () => {
    const app = await installation('open', undefined, {});
    await opensNoConsole(await newPage(), app.origin);
  });
});

describe('in user-based mode, in a real browser', () => {
  /** Invites a person with the host command and takes them from the link through their first sign-in; `followed`, a signed link the person follows before it. */
  async function newlySignedIn(followed = false, role = 'investigator') {
    const app = await installation('users', USER_BASED, TOTP_ENVIRONMENT);
    const printed = app.command('admin', 'invite', '--role', role, '--name', ADA.name, ADA.login);
    const link = /^(http\S+\/invite#t=\S+)$/m.exec(printed)?.[1];
    if (link === undefined) throw new Error('the command printed no link');
    const page = await newPage();

    await page.goto(link);
    await browserExpect(heading(page, /^Join /)).toBeVisible();
    const key = ((await page.locator('.invite-key').textContent()) ?? '').replace(/\s/g, '');
    expect(key).toMatch(/^[A-Z2-7]{16,}$/);
    await page.getByLabel('Password', { exact: true }).focus();
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Tab');
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Tab');
    const setUp = totpStepAt(new Date());
    await page.keyboard.type(codeAt(key, setUp));
    await page.keyboard.press('Enter');
    await browserExpect(page.getByRole('heading', { name: 'Your account is ready' })).toBeVisible();
    let linked: string | undefined;
    const asked = watchingLink(page);
    if (followed) {
      app.command('grant', ADA.login, 'demo');
      linked = app.command(...LINKED).trim();
      await page.goto(linked);
      await browserExpect(linkNotice(page)).toBeVisible();
    } else {
      await page.getByRole('button', { name: 'Sign in' }).click();
    }

    // the sign-in: the password, then a code of a later time step than the one that set the authenticator up
    await browserExpect(heading(page, 'Sign in')).toBeVisible();
    await page.getByLabel('Sign-in name').fill(ADA.login);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('Digit 1 of 6').focus();
    await page.keyboard.type(codeAt(key, setUp + 1));
    await page.keyboard.press('Enter');
    if (linked === undefined) {
      await browserExpect(heading(page, NO_SOURCE)).toBeVisible();
      await browserExpect(page.getByRole('navigation')).toHaveCount(0);
    } else {
      await arrivesAtLink(page, linked, asked);
    }
    expect(await rows(app.database.ownerUrl, "SELECT login_name, role FROM users WHERE login_name = 'ada.example'")).toEqual([{ login_name: ADA.login, role }]);
    return { app, page };
  }

  it('takes a person who follows a signed link while signed out through sign-in to the address of the link', async () => {
    await newlySignedIn(true);
  });

  const endedSessions = (url: string) => rows(url, 'SELECT revoked_at IS NOT NULL AS ended FROM sessions');

  const signedOutForGood = async (page: Page) => {
    await browserExpect(heading(page, 'Sign in')).toBeVisible();
    await page.reload();
    await browserExpect(heading(page, 'Sign in')).toBeVisible();
    await browserExpect(page.getByRole('navigation')).toHaveCount(0);
  };

  it('takes a person invited by the host command from the link to the workspace, and out again', async () => {
    const { app, page } = await newlySignedIn();
    app.command('grant', ADA.login, 'demo');
    await page.reload();
    await browserExpect(page.getByRole('navigation')).toBeVisible();
    await browserExpect(page.getByRole('region', { name: 'Identity' })).toContainText(ADA.name);

    await signOutOf(page, ADA.name);
    await signedOutForGood(page);
    expect(await endedSessions(app.database.ownerUrl)).toEqual([{ ended: true }]);
  });

  it('takes the console from an Administrator who is made one no longer, and gives it to no Investigator or Viewer', async () => {
    const { app, page } = await newlySignedIn(false, 'administrator');
    app.command('grant', ADA.login, 'demo');
    await losesTheConsole(page, app.origin, (role) => rows(app.database.ownerUrl, `UPDATE users SET role = '${role}' WHERE login_name = 'ada.example'`));
  });

  it('says that no source is granted on an application that was open when the host command removed the grant', async () => {
    const { app, page } = await newlySignedIn();
    app.command('grant', ADA.login, 'demo');
    await page.reload();
    const list = page.getByRole('navigation').getByRole('link', { name: 'Investigations' });
    await list.click();
    await browserExpect(page.getByRole('heading', { name: 'No investigations yet' })).toBeVisible();

    app.command('revoke', ADA.login, 'demo');
    await page.getByRole('navigation').getByRole('link', { name: 'Home' }).click();
    await list.click();

    await browserExpect(page.getByRole('heading', { name: 'No source is granted to you' })).toBeVisible();
    await browserExpect(page.getByRole('region', { name: 'Source' })).toContainText('No source granted');
    await browserExpect(page.getByRole('tab').first()).toHaveText('Investigations (0)');
  });

  it('shows a person with no grant that they have no source, and signs them out from there', async () => {
    const { app, page } = await newlySignedIn();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await signedOutForGood(page);
    expect(await endedSessions(app.database.ownerUrl)).toEqual([{ ended: true }]);
  });
});

describe('in single sign-on mode, against Keycloak, in a real browser', () => {
  beforeAll(async () => {
    keycloak = await startKeycloak([REALM], { redirectUri: `http://localhost:${port}/v1/auth/oidc/callback`, postLogoutRedirectUri: `http://localhost:${port}/signin` });
  });
  const sso = (issuer: string) => ({ mode: 'sso', sso: { issuer, client_id: CLIENT.clientId, client_secret_env: 'OIDC_CLIENT_SECRET', roles: { administrator: ['neburyx-administrators'], investigator: ['neburyx-investigators'] } } });
  const start = async () => {
    if (keycloak === undefined) throw new Error('the provider is used inside a test');
    return installation('sso', sso(keycloak.issuer(REALM)), { OIDC_CLIENT_SECRET: CLIENT.clientSecret });
  };
  const atProvider = async (page: Page, person: { readonly username: string; readonly password: string }) => {
    await page.getByRole('button', { name: 'Continue with single sign-on' }).click();
    await page.locator('#username').fill(person.username);
    await page.locator('#password').fill(person.password);
    await page.locator('#kc-login').click();
  };

  it('takes a person of a mapped group to the workspace and out through the provider’s end-session page', async () => {
    const app = await start();
    const endSession = `${keycloak?.issuer(REALM) ?? ''}/protocol/openid-connect/logout`;
    const page = await newPage();
    await page.goto(app.origin);
    await browserExpect(heading(page, 'Sign in')).toBeVisible();
    await atProvider(page, INES);
    await browserExpect(heading(page, NO_SOURCE)).toBeVisible();
    await browserExpect(page.getByRole('navigation')).toHaveCount(0);

    // the provider asks to confirm where it was not given the token of the person, and sends the browser back
    const backFromProvider = async () => {
      await page.waitForURL((url) => url.href.startsWith(endSession));
      const confirm = page.locator('#kc-logout');
      if ((await confirm.count()) > 0) await confirm.click();
      await page.waitForURL(`${app.origin}/signin`);
    };
    await page.getByRole('button', { name: 'Sign out' }).click();
    await backFromProvider();

    const [person] = await rows(app.database.ownerUrl, "SELECT id FROM users WHERE issuer <> 'local'");
    app.command('grant', String(person?.['id']), 'demo');
    await atProvider(page, INES);
    await browserExpect(page.getByRole('navigation')).toBeVisible();

    const visited: string[] = [];
    page.on('framenavigated', (frame) => frame === page.mainFrame() && visited.push(frame.url()));
    await signOutOf(page, INES.username);
    await backFromProvider();
    const atEnd = visited.findIndex((address) => address.startsWith(endSession));
    expect(atEnd, visited.join(' ')).toBeGreaterThanOrEqual(0);
    expect(visited.findIndex((address) => address === `${app.origin}/signin`)).toBeGreaterThan(atEnd);
    await browserExpect(heading(page, 'Sign in')).toBeVisible();
    await page.reload();
    await browserExpect(heading(page, 'Sign in')).toBeVisible();
    await browserExpect(page.getByRole('navigation')).toHaveCount(0);
    // the browser's own cookies are asked, and the application answers nobody
    expect((await page.request.get(`${app.origin}/v1/me`)).status()).toBe(401);
    expect(await rows(app.database.ownerUrl, "SELECT revoked_at IS NOT NULL AS ended FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.issuer <> 'local'")).toEqual([{ ended: true }, { ended: true }]);
  });

  it('takes a person who follows a signed link while signed out through the provider and back to the address of the link', async () => {
    const app = await start();
    const page = await newPage();
    await page.goto(app.origin);
    await atProvider(page, INES);
    await browserExpect(heading(page, NO_SOURCE)).toBeVisible();
    const [person] = await rows(app.database.ownerUrl, "SELECT id FROM users WHERE issuer <> 'local'");
    app.command('grant', String(person?.['id']), 'demo');
    // a browser with no session, here and at the provider
    const other = await newPage();
    const linked = app.command(...LINKED).trim();
    const started: string[] = [];
    other.on('request', (request) => new URL(request.url()).pathname === '/v1/auth/oidc/login' && started.push(request.postData() ?? ''));
    const asked = watchingLink(other);

    await other.goto(linked);
    await browserExpect(linkNotice(other)).toBeVisible();
    await atProvider(other, INES);

    await arrivesAtLink(other, linked, asked);
    expect(started.join('')).toMatch(/^\{"returnPath":"\/\?referral=[A-Za-z0-9_-]{22}"\}$/);
  });

  it('takes the console from an Administrator who is made one no longer, and gives it to no Investigator or Viewer', async () => {
    const app = await start();
    const page = await newPage();
    await page.goto(app.origin);
    await atProvider(page, ADDIE);
    await browserExpect(heading(page, NO_SOURCE)).toBeVisible();
    const [person] = await rows(app.database.ownerUrl, "SELECT id FROM users WHERE issuer <> 'local'");
    const id = String(person?.['id']);
    app.command('grant', id, 'demo');
    await page.reload();
    await browserExpect(page.getByRole('navigation').first()).toBeVisible();
    await losesTheConsole(page, app.origin, (role) => rows(app.database.ownerUrl, `UPDATE users SET role = '${role}' WHERE id = '${id}'`));
  });

  it('shows a person of no mapped group the no-access state and nothing else', async () => {
    const app = await start();
    const page = await newPage();
    await page.goto(app.origin);
    await atProvider(page, NORA);
    await browserExpect(heading(page, 'Signed in · no role')).toBeVisible();
    await browserExpect(page.getByRole('navigation')).toHaveCount(0);
    expect(await rows(app.database.ownerUrl, "SELECT role FROM users WHERE issuer <> 'local'")).toEqual([{ role: null }]);
  });
});
