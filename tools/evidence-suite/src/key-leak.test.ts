import { generateKeyPairSync } from 'node:crypto';
import { createLocalSigner } from '@neburyx/ee-evidence';
import { afterAll, describe, expect, it } from 'vitest';
import { el, removeWebRoot, startSuite } from './testing/rig.js';

afterAll(removeWebRoot);

const pair = generateKeyPairSync('ed25519');
const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const keyBody = privatePem.replace(/-----[A-Z ]+-----|\s/g, '');
const keyBytes = pair.privateKey.export({ type: 'pkcs8', format: 'der' });
const rawSeed = keyBytes.subarray(keyBytes.length - 32);

/** The key as a PEM body, as its 32 raw bytes, or as the PEM marker: any of the three in a text is a leak. */
const holdsKey = (text: string): boolean => {
  const buffer = Buffer.from(text, 'latin1');
  return text.includes(keyBody) || buffer.includes(rawSeed) || text.includes('PRIVATE KEY');
};

const view = { entities: [el('widget', 'W-1')] };

describe('the signing key in what a capture leaves', () => {
  it('is in no audit event, response body or log line of a capture, a refusal and a failure', async () => {
    const logLines: string[] = [];
    const collected: string[] = [];
    const signer = createLocalSigner(privatePem);

    const done = await startSuite({ signer, publicKeyPem, rig: { logLines } });
    const investigation = await done.rig.open();
    collected.push((await done.capture(investigation.id, view)).body);
    collected.push((await done.capture(investigation.id, { entities: Array.from({ length: 301 }, (_unused, i) => el('widget', `W-${i}`)) })).body);
    collected.push((await done.capture(investigation.id, { entities: [el('widget', 'W-404')] })).body);
    collected.push(JSON.stringify(done.audits));
    await done.rig.stop();

    const unavailable = await startSuite({ signer, unavailable: 'key-not-configured', rig: { logLines } });
    collected.push((await unavailable.capture((await unavailable.rig.open()).id, view)).body);
    await unavailable.rig.stop();

    const failing = await startSuite({ signer, auditFails: true, rig: { logLines } });
    collected.push((await failing.capture((await failing.rig.open()).id, view)).body);
    await failing.rig.stop();

    collected.push(...logLines);
    expect(collected.length).toBeGreaterThan(6);
    expect(collected.filter(holdsKey)).toEqual([]);
  });

  it('is found by the check in a text that holds it, in any of its three forms', () => {
    expect(holdsKey(`x ${keyBody} y`)).toBe(true);
    expect(holdsKey(privatePem)).toBe(true);
    expect(holdsKey(Buffer.from(rawSeed).toString('latin1'))).toBe(true);
    expect(holdsKey(publicKeyPem)).toBe(false);
  });
});
