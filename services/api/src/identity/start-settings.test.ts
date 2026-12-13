import { describe, expect, it } from 'vitest';
import { identityServerOf } from './start-settings.js';

const onHost = { host: '127.0.0.1', inContainer: false };
const inContainer = { host: '0.0.0.0', inContainer: true };

describe('the server settings of a start with a sign-in mode', () => {
  it('needs the public address, and names a key that is not allowed', () => {
    expect(identityServerOf(undefined, onHost)).toEqual({ ok: false, problems: ['server.public_url is required where auth.mode is set'] });
    expect(identityServerOf({ public_url: 'http://nbx.example' }, onHost)).toMatchObject({ ok: false, problems: [expect.stringContaining('server.public_url')] });
  });

  it('stops a cleartext installation that listens beyond loopback outside a container', () => {
    expect(identityServerOf({ public_url: 'http://localhost:8080' }, { host: '0.0.0.0', inContainer: false })).toMatchObject({ ok: false });
  });

  it('marks a cleartext installation in a container, for the warning, and no other', () => {
    expect(identityServerOf({ public_url: 'http://localhost:8080' }, inContainer)).toMatchObject({ ok: true, origin: 'http://localhost:8080', cleartextInContainer: true });
    expect(identityServerOf({ public_url: 'https://nbx.example' }, inContainer)).toMatchObject({ ok: true, cleartextInContainer: false });
    expect(identityServerOf({ public_url: 'http://localhost:8080' }, onHost)).toMatchObject({ ok: true, cleartextInContainer: false });
  });
});
