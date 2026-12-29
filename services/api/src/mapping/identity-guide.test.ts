import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { BlockList } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_DRAFT_DOCUMENT_BYTES } from '@neburyx/contracts';
import { createIdentityExtension } from '@neburyx/ee-auth';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { TYPE_RULES_USAGE } from '../commands.js';
import { identityServerOf } from '../identity/start-settings.js';
import { Doc, REPOSITORY_ROOT } from '../testing/doc.js';
import { IDENTITY_BLOCKS, identityBlock, identityGuide, fencedBlocks } from '../testing/identity-guide.js';
import { parseMapping } from './load.js';

const read = (path: string): string => readFileSync(join(REPOSITORY_ROOT, path), 'utf8');

const mappingOf = (name: 'mapping-loopback' | 'mapping-tls' | 'mapping-sso') => parseMapping(`sources: []\n${identityBlock(name)}\n`, 'identity.md');

const composeOverride = z
  .object({
    services: z.object({
      api: z.object({ networks: z.array(z.string()) }),
      proxy: z.object({ image: z.string(), ports: z.array(z.string()), volumes: z.array(z.string()), networks: z.object({ edge: z.object({ ipv4_address: z.string() }) }) }),
    }),
    networks: z.object({ edge: z.object({ ipam: z.object({ config: z.tuple([z.object({ subnet: z.string() })]) }) }) }),
  })
  .parse(parse(identityBlock('compose-tls')));

/** Each row of the table of defaults: its setting and the default as written, unit included. */
function settingRows(): Readonly<Record<string, string>> {
  return Object.fromEntries(
    identityGuide.lines.flatMap((line) => {
      const cells = line.split('|').map((cell) => cell.trim());
      const setting = /^`(auth\.[a-z_.]+)`$/.exec(cells[3] ?? '')?.[1];
      return setting === undefined ? [] : [[setting, cells[2] ?? '']];
    }),
  );
}

/** The defaults as the schemas of the settings declare them. */
function declaredDefaults(): Readonly<Record<string, string>> {
  const throttling = read('ee/auth/src/sign-in-limits/settings.ts');
  const sessions = read('ee/auth/src/sessions/settings.ts');
  const whole = (key: string) => Number(new RegExp(`\\b${key}: whole\\(\\d[\\d_]*, \\d[\\d_]*, (\\d+)\\)`).exec(throttling)?.[1]);
  const constant = (name: string) => Number(new RegExp(`const ${name} = \\{[^}]*default: (\\d+)`).exec(sessions)?.[1]);
  return {
    'auth.lockout.attempts': `${whole('attempts')}`,
    'auth.lockout.minutes': `${whole('minutes')} minutes`,
    'auth.sign_in_limits.per_name': `${whole('per_name')}`,
    'auth.sign_in_limits.per_address': `${whole('per_address')}`,
    'auth.sign_in_limits.total': `${whole('total')}`,
    'auth.session.idle_minutes': `${constant('IDLE_MINUTES')} minutes`,
    'auth.session.absolute_hours': `${constant('ABSOLUTE_HOURS')} hours`,
  };
}

describe('the steps of a rule that hides types', () => {
  const part = (path: string): string => {
    const [, after = ''] = read(path).split('\n## Hide types from a role\n');
    return after.split('\n## ')[0] ?? '';
  };
  const see = 'docker compose run --rm --no-deps api type-rules';
  const record = `${see} record`;
  const restart = 'docker compose up --wait --force-recreate api';
  const migrate = 'docker compose run --rm migrate';

  it('are given in order on the grants page: to change a rule, then for a first install that has one', () => {
    const commands = [...part('docs/grants.md').matchAll(/```bash\n([\s\S]*?)\n```/g)].map((match) => match[1]);
    expect(commands).toEqual([see, record, restart, migrate, record, 'docker compose up --wait']);
  });

  it('are given on the sign-in page too, with a link to the grants page', () => {
    const text = part('docs/identity.md');
    for (const command of [see, record, restart, migrate]) expect(text).toContain(`\`${command}\``);
    expect(text).toContain('(grants.md#hide-types-from-a-role)');
  });

  it('use the command of the product and services the compose file holds', () => {
    expect(TYPE_RULES_USAGE).toContain('type-rules [record]');
    const compose = z.object({ services: z.record(z.string(), z.unknown()) }).parse(parse(read('deploy/compose/compose.yaml'), { logLevel: 'error' }));
    expect(Object.keys(compose.services)).toEqual(expect.arrayContaining(['api', 'migrate']));
  });
});

describe('the sign-in guide', () => {
  it('marks each block a person runs or saves once', () => {
    expect(fencedBlocks().map((block) => block.name ?? `unmarked at line ${block.line}`).sort()).toEqual([...IDENTITY_BLOCKS].sort());
  });

  it('gives the provider the redirect address the server listens on', () => {
    const path = /const CALLBACK_PATH = '([^']+)';/.exec(read('ee/auth/src/sso/routes.ts'))?.[1];
    expect(path).toBeDefined();
    expect(identityGuide.lines.join('\n')).toContain(`followed by \`${path}\``);
  });

  it('shows only YAML that loads', () => {
    for (const block of fencedBlocks().filter((found) => found.info === 'yaml')) expect(() => parse(block.text) as unknown, `line ${block.line}`).not.toThrow();
  });

  it('shows mapping blocks that load and that a start accepts, each with its public address', () => {
    for (const name of ['mapping-loopback', 'mapping-tls'] as const) {
      const mapping = mappingOf(name);
      expect(mapping.auth).toMatchObject({ mode: 'user_based', totp_key_env: 'NEBURYX_TOTP_KEY' });
      expect(identityServerOf(mapping.server, { host: '0.0.0.0', inContainer: true }).ok, name).toBe(true);
    }
  });

  it('shows single sign-on settings that load, map a group to every role and pass the server check', () => {
    const mapping = mappingOf('mapping-sso');
    expect(mapping.auth).toMatchObject({ mode: 'sso', sso: { roles: { administrator: expect.any(Array) as unknown, investigator: expect.any(Array) as unknown, viewer: expect.any(Array) as unknown } } });
    expect(identityServerOf(mapping.server, { host: '0.0.0.0', inContainer: true }).ok).toBe(true);
  });

  it('shows break-glass settings that load beside the single sign-on ones, and gives its events and limits as the server has them', () => {
    const raw = (name: 'mapping-sso' | 'mapping-break-glass') => z.object({ auth: z.record(z.string(), z.unknown()) }).passthrough().parse(parse(identityBlock(name)));
    const merged = { ...raw('mapping-sso'), auth: { ...raw('mapping-sso').auth, ...raw('mapping-break-glass').auth } };
    const mapping = parseMapping(`sources: []\n${stringify(merged)}`, 'identity.md');
    expect(mapping.auth).toMatchObject({ mode: 'sso', totp_key_env: 'NEBURYX_TOTP_KEY', break_glass: { allowed_cidrs: expect.any(Array) as unknown } });
    const emptied = { ...merged, auth: { ...merged.auth, break_glass: { allowed_cidrs: [] } } };
    expect(() => parseMapping(`sources: []\n${stringify(emptied)}`, 'identity.md')).toThrow(/allowed_cidrs/);
    const sources = ['alert.ts', 'account.ts', 'command.ts'].map((file) => read(`ee/auth/src/break-glass/${file}`)).join('') + read('ee/auth/src/sign-in-limits/throttle.ts') + read('ee/auth/src/local-sign-in/sign-in.ts');
    for (const name of ['identity.break_glass_alert', 'auth.break_glass.alert', 'auth.break_glass.signin', 'user.break_glass.create', 'user.break_glass.replace', 'user.break_glass.unlock']) {
      expect(identityGuide.text).toContain(`\`${name}\``);
      expect(sources).toContain(`'${name}'`);
    }
    const throttle = read('ee/auth/src/sign-in-limits/throttle.ts');
    expect(throttle).toContain('BREAK_GLASS_WINDOW_MS = 10_000');
    expect(throttle).toContain('ALERT_FAILURES = 5');
    expect(throttle).toContain('ALERT_WINDOW_MS = 15 * 60_000');
    expect(identityGuide.text).toContain('one password attempt in 10 seconds');
    expect(identityGuide.text).toContain('five failures within 15 minutes');
    expect(read('ee/auth/src/break-glass/account.ts')).toContain("DISPLAY_NAME = 'Emergency administrator'");
    expect(identityGuide.text).toContain('**Emergency administrator**');
  });

  it('states the unlock output and the next attempt of a slowed address as the unlock test proves them', () => {
    const proof = read('services/api/src/identity/break-glass.integration.test.ts');
    const printed = 'The sign-in limits of the break-glass account are cleared.';
    expect(proof).toContain(`[0, '', '${printed}\\n']`);
    expect(proof).toContain("admits the next attempt of a slowed address while the server runs");
    expect(read('docs/identity.md')).toContain(`prints "${printed}" and exits 0`);
  });

  it('says of a changed key what the sign-in tests prove: no lock, no alert, and a warning that names the cause', () => {
    const throttling = read('services/api/src/identity/sign-in-throttling.integration.test.ts');
    const breakGlass = read('services/api/src/identity/break-glass.integration.test.ts');
    const named = 'the key of the authenticators was changed, and the log names the cause';
    expect(throttling).toContain(`is not locked, and not counted, by right passwords and codes that fail only because ${named}`);
    expect(breakGlass).toContain(`is not raised by right passwords and codes that fail only because ${named}`);
    for (const proof of [throttling, breakGlass]) expect(proof).toContain('identity\\.authenticator_key_mismatch');
    const guide = read('docs/identity.md');
    expect(guide).toContain('count toward no lock and not toward the break-glass alert');
    expect(guide).not.toContain('people who retry get locked');
    const key = guide.slice(guide.indexOf('### If the key is lost or changed'));
    expect(key.slice(0, key.indexOf('\n### ', 5))).toContain('`identity.authenticator_key_mismatch`');
    expect(guide.slice(guide.indexOf('**There is no key rotation**'))).toContain('`identity.authenticator_key_mismatch`');
  });

  it('describes the page of the break-glass account with the path and the words the application ships', () => {
    const path = /LOCAL_SIGN_IN_PATH = '([^']+)'/.exec(read('apps/web/src/session/sign-in-path.ts'))?.[1];
    expect(path).toBe('/signin/local');
    expect(identityGuide.text).toContain(`\`${path}\``);
    const copy = read('apps/web/src/sign-in/copy.ts');
    const emergency = copy.slice(copy.indexOf('export const EMERGENCY_COPY'), copy.indexOf('export const SIGN_IN_COPY'));
    const signIn = copy.slice(copy.indexOf('export const SIGN_IN_COPY'));
    const shipped = (block: string, key: string): string => new RegExp(`\\b${key}: '([^']+)'`).exec(block)?.[1] ?? '';
    const lines = [
      ...['title', 'intro', 'warning', 'passwordStep', 'tooMany'].map((key) => shipped(emergency, key)),
      ...['failed', 'unavailable', 'endedTitle', 'ended', 'back', 'continue', 'signIn', 'codeStep'].map((key) => shipped(signIn, key)),
    ];
    expect(lines.every((line) => line !== '')).toBe(true);
    const guide = identityGuide.text.replace(/\*\*/g, '');
    for (const line of lines) expect(guide, line).toContain(line);
    const where = read('apps/web/src/session/sign-in-path.ts');
    expect(where).toContain('isEmergencyAccount(me) ? LOCAL_SIGN_IN_PATH : SIGN_IN_PATH');
    expect(where).toContain("me?.identityMode === 'sso' && me.principal.localAccount === true");
    for (const file of ['apps/web/src/shell/identity-block.tsx', 'apps/web/src/workspace/rail-identity.tsx']) {
      expect(read(file), file).toContain("atProvider={answered.identityMode === 'sso' && !isEmergencyAccount(answered)}");
      expect(read(file), file).toContain('signInPath={signInPathOf(answered)}');
    }
    expect(read('apps/web/src/sign-in/sign-in-gate.tsx')).toContain('onNotHere={() => void navigate(SIGN_IN_PATH, { replace: true })}');
    expect(read('apps/web/src/sign-in/sign-in-gate.tsx')).toContain('<ToSignIn from=');
    expect(identityGuide.text).not.toMatch(/no sign-in page for this account|has no sign-in page|page for it yet/);
    expect(read('docs/configuration.md')).not.toMatch(/no sign-in page/);
    expect(read('docs/technical-architecture.md')).not.toMatch(/the application has no page for it yet|with no sign-in page yet|sign-in page is \*\*\[Later\]\*\*/);
  });

  it('states the limitations as the other public pages and the code have them', () => {
    const limits = identityGuide.text.slice(identityGuide.text.indexOf('\n## Limitations'));
    expect(limits.length).toBeGreaterThan(0);
    expect(limits).toContain('Grants decide which sources a person reads');
    expect(limits).toContain('fresh database');
    expect(limits).toContain('Do not remove the `auth` block');
    expect(read('docs/mapping-guide.md')).toContain('Do not remove the `auth` block');
    expect(read('docs/configuration.md')).toContain('run one API process where `auth.mode` is set');
    expect(limits).toContain('An account lock is stored and holds across a restart');
    expect(read('services/api/src/identity/restart.integration.test.ts')).toContain('keeps a lockout');
    expect(read('docs/configuration.md')).toContain('stays across a restart');
    for (const anchor of ['if-the-key-is-lost-or-changed', 'replace-a-lost-password-or-authenticator', 'replace-an-account-or-change-its-role', 'known-limits']) {
      expect(limits).toContain(`(#${anchor})`);
      expect(identityGuide.text, anchor).toMatch(new RegExp(`^#{2,3} ${anchor.replace(/-/g, '[ ,-]+')}`, 'im'));
    }
    expect(limits).not.toContain('no page for it');
    expect(limits).not.toContain('the key and the allowlist');
    expect(read('ee/auth/src/break-glass/allowlist.ts')).toContain('if (entries === undefined) return true');
    expect(read('apps/web/src/routes.tsx')).toContain("'/recover'");
    expect(identityGuide.text).toContain('[Limitations](#limitations)');
  });

  it('gives the Keycloak example the settings its own test realm is made with', () => {
    const realm = read('services/api/src/testing/keycloak.ts');
    const version = /keycloak:(\d+\.\d+\.\d+)@/.exec(realm)?.[1];
    expect(version).toBeDefined();
    const text = identityGuide.text;
    const example = text.slice(text.indexOf('### Example: Keycloak'), text.indexOf('### Add the settings'));
    expect(example).toContain(`Keycloak ${version}`);
    const wanted: readonly (readonly [string, string])[] = [
      ['directAccessGrantsEnabled: false', 'direct access grants and every other flow off'],
      ['standardFlowEnabled: true', '**Standard flow**'],
      ['publicClient: false', 'client authentication on'],
      ["protocolMapper: 'oidc-group-membership-mapper'", '**Group Membership**'],
      ["'claim.name': 'groups'", 'token claim name `groups`'],
      ["'full.path': 'false'", '**full group path off**'],
      ["'id.token.claim': 'true'", '**Add to ID token** on'],
      ["'access.token.claim': 'false'", '**Add to access token**'],
      ["'userinfo.token.claim': 'false'", '**Add to userinfo**'],
      ['emailVerified: true', 'a verified email address'],
      ['post.logout.redirect.uris', '**Valid post logout redirect URIs**'],
      ['redirectUris: [redirectUri]', '**Valid redirect URIs**'],
    ];
    for (const [inRealm, inGuide] of wanted) {
      expect(realm, inRealm).toContain(inRealm);
      expect(example, inGuide).toContain(inGuide);
    }
    expect(realm).toContain("attributes: { 'post.logout.redirect.uris': postLogoutRedirectUri }");
    expect(read('services/api/src/identity/real-provider.keycloak.test.ts')).toContain('const SIGNED_OUT = `${ORIGIN}/signin`;');
    expect(example).toContain('the sign-out return address, the origin of `server.public_url` followed by `/signin`');
    expect(example).toContain('**Add to ID token** on, and **Add to access token**, **Add to lightweight access token**, **Add to userinfo** and **Add to token introspection** off');
    expect(read('services/api/src/identity/real-provider.keycloak.test.ts')).toContain('const CALLBACK = `${ORIGIN}/v1/auth/oidc/callback`;');
    expect(example).toContain('In **Valid redirect URIs** put the one callback address of [the section above](#register-at-the-provider)');
    for (const reversed of ['direct access grants on', 'full group path on,', 'access token on']) expect(example).not.toContain(reversed);
  });

  it('mounts the private authority where NODE_EXTRA_CA_CERTS names it, and describes the failure its own test shows', () => {
    const volume = z.object({ type: z.literal('bind'), source: z.literal('./tls/provider-ca.pem'), target: z.string().startsWith('/'), read_only: z.literal(true), bind: z.object({ create_host_path: z.literal(false) }) });
    const override = z.object({ services: z.object({ api: z.object({ environment: z.object({ NODE_EXTRA_CA_CERTS: z.string() }), volumes: z.tuple([volume]) }) }) }).parse(parse(identityBlock('compose-ca')));
    expect(override.services.api.volumes[0].target).toBe(override.services.api.environment.NODE_EXTRA_CA_CERTS);
    const text = identityGuide.text;
    const section = text.slice(text.indexOf('### A provider whose certificate a private authority signed'), text.indexOf('### Start and sign in'));
    const test = read('services/api/src/identity/private-ca.keycloak.test.ts');
    for (const word of ['NODE_EXTRA_CA_CERTS', 'identity.provider_failed', 'identity.sign_in_failed', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'Sign-in did not complete', 'chmod 0644 tls/provider-ca.pem', 'Warning: Ignoring extra certs from']) expect(section, word).toContain(word);
    for (const word of ['NODE_EXTRA_CA_CERTS', 'identity.provider_failed', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', "outcome: 'failed'"]) expect(test, word).toContain(word);
    expect(read('ee/auth/src/sso/routes.ts')).toContain("await refused('provider', error)");
    expect(read('deploy/docker/Dockerfile')).toContain('USER node');
    for (const list of ['`compose.yaml:compose.tls.yaml:compose.ca.yaml`', '`compose.yaml:compose.ca.yaml`']) expect(section).toContain(list);
    expect(text.indexOf('### A provider whose certificate')).toBeLessThan(text.indexOf('### Start and sign in'));
  });

  it('names the groups claim and the log events as the server has them', () => {
    const claim = /DEFAULT_GROUPS_CLAIM = '([^']+)';/.exec(read('ee/auth/src/sso/role.ts'))?.[1];
    expect(identityGuide.text).toContain(`in the claim \`${claim}\``);
    const sources = `${read('ee/auth/src/sso/routes.ts')}${read('ee/auth/src/sso/role.ts')}${read('ee/auth/src/settings.ts')}`;
    for (const name of ['identity.groups_unreadable', 'identity.no_group_mapped', 'left-out', 'invalid']) {
      expect(identityGuide.text).toContain(`\`${name}\``);
      expect(sources).toContain(`'${name}'`);
    }
  });

  it('gives the sign-out return address, the labels and the failures as the application has them', () => {
    const routes = read('ee/auth/src/sso/routes.ts');
    const signInPage = /const SIGN_IN_PAGE = '([^']+)';/.exec(routes)?.[1];
    expect(signInPage).toBeDefined();
    expect(identityGuide.text).toContain(`followed by \`${signInPage}\` as the sign-out return address`);
    for (const name of ['identity.provider_failed', 'identity.sign_in_failed']) {
      expect(identityGuide.text).toContain(`\`${name}\``);
      expect(routes).toContain(`'${name}'`);
    }
    for (const stage of ['state', 'response', 'provider', 'person', 'store']) {
      expect(identityGuide.text).toContain(`\`${stage}\``);
      expect(routes).toContain(`'${stage}'`);
    }
    const minutes = /const LIFETIME_MS = (\d+) \* 60_000;/.exec(read('ee/auth/src/sso/pending.ts'))?.[1];
    expect(identityGuide.text).toContain(`more than ${minutes} minutes`);
    expect(read('apps/web/src/sign-in/copy.ts')).toContain("continue: 'Continue with single sign-on'");
    expect(read('apps/web/src/account/copy.ts')).toContain("account: 'Account'");
  });

  it('states the defaults of the sign-in settings, with their units, and links the ranges', () => {
    expect(settingRows()).toEqual(declaredDefaults());
    expect(identityGuide.links().map((link) => link.target)).toContain('mapping-guide.md#the-auth-section');
  });

  it('gives only admin commands and options that exist', () => {
    const usage = createIdentityExtension().commands?.find((command) => command.name === 'admin')?.usage.split('\n') ?? [];
    const lines = [...fencedBlocks().flatMap((block) => (block.info === 'bash' ? block.text.split('\n') : [])), ...identityGuide.lines.flatMap((line) => [...line.matchAll(/`([^`]*\badmin [^`]*)`/g)].map((match) => match[1] ?? ''))];
    const commands = lines.flatMap((line) => {
      const match = /\bapi admin (\S+)(.*)$/.exec(line);
      return match === null ? [] : [{ word: match[1] ?? '', rest: match[2] ?? '' }];
    });
    expect(commands.map((command) => command.word)).toEqual(expect.arrayContaining(['invite', 'disable', 'enable', 'recovery-link']));
    for (const { word, rest } of commands) {
      const found = usage.find((line) => line.startsWith(`admin ${word} `));
      expect(found, word).toBeDefined();
      for (const [option] of rest.matchAll(/--[a-z-]+/g)) expect(found, option).toContain(option);
    }
    for (const word of ['--role', '--name', '--email']) expect(usage.join('\n')).toContain(word);
  });

  it('gives only Compose commands for services its files hold', () => {
    const compose = z.object({ services: z.record(z.string(), z.unknown()) }).parse(parse(read('deploy/compose/compose.yaml'), { logLevel: 'error' }));
    const services = new Set([...Object.keys(compose.services), ...Object.keys(composeOverride.services)]);
    const commands = fencedBlocks().filter((block) => block.info === 'bash').flatMap((block) => block.text.split('\n')).filter((line) => line.startsWith('docker compose '));
    expect(commands.length).toBeGreaterThan(0);
    const known = [/^docker compose up --wait$/, /^docker compose up --wait --force-recreate (\S+)$/, /^docker compose run --rm --no-deps (\S+) admin .+$/, /^docker compose config --services$/, /^docker compose exec (\S+) sh -c '.+'$/];
    for (const command of commands) {
      const match = known.map((pattern) => pattern.exec(command)).find((found) => found !== null);
      expect(match, command).toBeDefined();
      if (match?.[1] !== undefined) expect([...services], command).toContain(match[1]);
    }
    for (const [, service = ''] of identityGuide.text.matchAll(/`docker compose restart (\S+)`/g)) expect([...services]).toContain(service);
  });

  it('names only variables that the compose files or its own blocks hold', () => {
    const held = [read('deploy/compose/compose.yaml'), identityBlock('compose-tls'), identityBlock('mapping-loopback'), identityBlock('mapping-sso')].join('\n');
    const names = new Set([...identityGuide.text.matchAll(/\bNEBURYX_[A-Z0-9_]+\b/g)].map((match) => match[0]));
    expect(names.size).toBeGreaterThan(0);
    for (const name of names) expect(held, name).toContain(name);
  });

  it('gives the proxy the address the application is told to trust, inside its network', () => {
    const address = composeOverride.services.proxy.networks.edge.ipv4_address;
    const [subnet = '', bits = ''] = composeOverride.networks.edge.ipam.config[0].subnet.split('/');
    const network = new BlockList();
    network.addSubnet(subnet, Number(bits), 'ipv4');
    expect(network.check(address, 'ipv4')).toBe(true);
    expect(parse(identityBlock('mapping-tls'))).toMatchObject({ server: { trusted_proxies: [`${address}/32`] } });
    expect(composeOverride.services.api.networks).toEqual(['default', 'edge']);
  });

  it('configures the proxy to overwrite what a client sent and to carry the largest request', () => {
    const nginx = identityBlock('nginx');
    expect(nginx).toContain('proxy_set_header X-Forwarded-Proto https;');
    expect(nginx).toContain('proxy_set_header X-Forwarded-For $remote_addr;');
    expect(nginx).not.toContain('proxy_add_x_forwarded_for');
    const host = new URL(z.object({ server: z.object({ public_url: z.string() }) }).parse(parse(identityBlock('mapping-tls'))).server.public_url).hostname;
    expect(nginx).toContain(`server_name ${host};`);
    const limit = Number(/client_max_body_size (\d+)m;/.exec(nginx)?.[1]) * 1024 * 1024;
    const capture = Number(/EVIDENCE_PACK_CAPTURE_BODY_LIMIT = ([\d_]+);/.exec(read('ee/evidence/src/capture-route.ts'))?.[1]?.replaceAll('_', ''));
    expect(capture).toBeGreaterThan(2 * MAX_DRAFT_DOCUMENT_BYTES + 4096);
    expect(limit).toBeGreaterThanOrEqual(capture);
  });

  it('makes a key of 32 bytes in a file only its owner reads, once, keeping what the file holds', () => {
    const folder = mkdtempSync(join(tmpdir(), 'identity-key-'));
    try {
      const file = join(folder, 'source.env');
      writeFileSync(file, 'MY_GRAPH_USER=reader');
      chmodSync(file, 0o644);
      const run = () => spawnSync('bash', ['-c', identityBlock('key')], { cwd: folder, encoding: 'utf8' });
      expect(run().status).toBe(0);
      const written = readFileSync(file, 'utf8');
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(written).toMatch(/^MY_GRAPH_USER=reader$/m);
      const value = /^NEBURYX_TOTP_KEY=(.+)$/m.exec(written)?.[1] ?? '';
      expect(Buffer.from(value, 'base64')).toHaveLength(32);
      expect(run().stdout).toContain('already set');
      expect(readFileSync(file, 'utf8')).toBe(written);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);

  it('writes no key and fails when openssl does', () => {
    const folder = mkdtempSync(join(tmpdir(), 'identity-no-key-'));
    try {
      writeFileSync(join(folder, 'openssl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      const run = spawnSync('bash', ['-c', identityBlock('key')], { cwd: folder, encoding: 'utf8', env: { ...process.env, PATH: `${folder}:${process.env['PATH'] ?? ''}` } });
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain('no key was written');
      expect(readFileSync(join(folder, 'source.env'), 'utf8')).toBe('');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);

  it('makes a server certificate for its host that its own authority signed, and replaces no authority', () => {
    const folder = mkdtempSync(join(tmpdir(), 'identity-tls-'));
    try {
      const run = (block: 'tls-folder' | 'certificates') => spawnSync('bash', ['-c', identityBlock(block)], { cwd: folder, encoding: 'utf8' });
      expect(run('tls-folder').status).toBe(0);
      const made = run('certificates');
      expect(made.status, made.stderr).toBe(0);
      const pem = readFileSync(join(folder, 'tls/ca.pem'));
      const authority = new X509Certificate(pem);
      const server = new X509Certificate(readFileSync(join(folder, 'tls/server.pem')));
      expect([authority.ca, server.ca]).toEqual([true, false]);
      expect(server.checkIssued(authority) && server.verify(authority.publicKey)).toBe(true);
      const host = new URL(z.object({ server: z.object({ public_url: z.string() }) }).parse(parse(identityBlock('mapping-tls'))).server.public_url).hostname;
      expect(server.checkHost(host)).toBe(host);
      for (const name of ['ca.key', 'server.key']) expect(statSync(join(folder, 'tls', name)).mode & 0o777, name).toBe(0o600);

      expect(run('certificates').status).not.toBe(0);
      expect(readFileSync(join(folder, 'tls/ca.pem'))).toEqual(pem);

      // what a run that stopped part-way, or another authority, left behind is not written over
      for (const name of ['ca.pem', 'ca.key', 'server.key']) rmSync(join(folder, 'tls', name));
      const left = readFileSync(join(folder, 'tls/server.pem'));
      const refused = run('certificates');
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain('nothing replaced');
      expect(readFileSync(join(folder, 'tls/server.pem'))).toEqual(left);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);

  it('tells Compose of both files without changing a setting already there', () => {
    const folder = mkdtempSync(join(tmpdir(), 'identity-compose-'));
    try {
      // a file edited by hand may end without a newline
      writeFileSync(join(folder, '.env'), 'NEBURYX_TAG=local');
      const run = () => spawnSync('bash', ['-c', identityBlock('compose-file')], { cwd: folder, encoding: 'utf8' });
      run();
      run();
      expect(readFileSync(join(folder, '.env'), 'utf8')).toBe('NEBURYX_TAG=local\nCOMPOSE_FILE=compose.yaml:compose.tls.yaml\n');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('keeps the files it has people make out of git and out of the image build', () => {
    expect(read('.gitignore').split('\n')).toEqual(expect.arrayContaining(['deploy/compose/tls/', 'deploy/compose/compose.tls.yaml', 'deploy/compose/compose.ca.yaml', 'deploy/compose/source.env']));
    expect(read('.dockerignore').split('\n')).toEqual(expect.arrayContaining(['deploy/compose/tls', 'deploy/compose/compose.tls.yaml', 'deploy/compose/compose.ca.yaml', 'deploy/compose/source.env']));
  });

  it('holds no planning label and no address but loopback, the proxy network, the name server and the documentation range', () => {
    expect(identityGuide.text).not.toMatch(/\b(EP|FE|F|B|OD|DM|G|Q)-\d+\b/);
    expect(identityGuide.text).not.toMatch(/\b(Q([1-9]|10)|D[1-5])\b/);
    const addresses = [...identityGuide.text.matchAll(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g)].map((match) => match[0]);
    expect(addresses.filter((address) => !['127.0.0.1', '127.0.0.11', '172.18.0.1'].includes(address) && !address.startsWith('172.31.250.') && !address.startsWith('192.0.2.'))).toEqual([]);
  });

  it('has every link, its own included, pointing at something', () => {
    for (const link of identityGuide.links()) {
      if (/^https?:/.test(link.target)) continue;
      const resolved = link.target.startsWith('#') ? { exists: true, anchorFound: identityGuide.anchors().includes(link.target.slice(1)) } : identityGuide.resolveLink(link.target);
      expect([resolved.exists, resolved.anchorFound], link.target).toEqual([true, true]);
    }
  });

  it('is linked from the README, the install page and the configuration page', () => {
    for (const path of ['README.md', 'docs/install.md', 'docs/configuration.md', 'docs/README.md', 'deploy/compose/README.md', 'deploy/docker/README.md', 'docs/mapping-guide.md']) {
      const targets = new Doc(path).links().map((link) => link.target.split('#')[0] ?? '');
      expect(targets.some((target) => target.endsWith('identity.md')), path).toBe(true);
    }
  });

  it('leaves no page saying the application cannot have a sign-in', () => {
    for (const page of ['README.md', 'docs/install.md', 'docs/configuration.md', 'docs/mapping-guide.md', 'docs/technical-architecture.md', 'deploy/compose/README.md', 'deploy/demo/README.md', 'deploy/docker/README.md', 'ee/README.md']) {
      expect(read(page), page).not.toMatch(/Community has no sign-in|No page accepts the link|Nothing enforces|has no sign-in yet|No way to sign in is built/i);
    }
  });
});
