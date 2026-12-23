import { describe, expect, it } from 'vitest';
import type { SignedLink } from '@neburyx/contracts';
import { checkSignedLink, readLinkSecret, signatureOf, signedTextOf, type LinkParts } from './signed-link.js';

const SECRET = Buffer.from('synthetic-link-secret-for-tests!', 'utf8');
const OTHER = Buffer.from('another-synthetic-secret-of-32b!', 'utf8');
const EXPIRES = 2_000_000_000;
const BEFORE = new Date((EXPIRES - 1) * 1000);
const PARTS: LinkParts = { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1', caseRef: 'CASE-1', expires: String(EXPIRES) };

const signed = (parts: LinkParts = PARTS, secret: Buffer = SECRET): SignedLink => ({
  sourceId: parts.sourceId,
  entityType: parts.entityType,
  stableId: parts.stableId,
  ...(parts.caseRef === undefined ? {} : { caseRef: parts.caseRef }),
  expires: parts.expires,
  signature: signatureOf(parts, secret),
});

describe('the signed text', () => {
  it('is the version, then each field after its length in bytes, with an empty field for no case reference', () => {
    expect(signedTextOf(PARTS)).toBe('neburyx-link-v18:source-a6:kind-a3:A-16:CASE-110:2000000000');
    expect(signedTextOf({ ...PARTS, stableId: 'Zoë', caseRef: undefined })).toBe('neburyx-link-v18:source-a6:kind-a4:Zoë0:10:2000000000');
  });

  it('does not read two different links as one, wherever a value is cut', () => {
    expect(signedTextOf({ ...PARTS, stableId: 'a1:b', caseRef: 'c' })).not.toBe(signedTextOf({ ...PARTS, stableId: 'a', caseRef: 'b1:c' }));
  });

  it('keeps the two spellings of a letter apart, since nothing is normalized', () => {
    expect(signatureOf({ ...PARTS, stableId: 'Zo\u00eb' }, SECRET)).not.toBe(signatureOf({ ...PARTS, stableId: 'Zoe\u0308' }, SECRET));
  });
});

describe('the check of a signed link', () => {
  it('accepts a genuine link until the second it expires', () => {
    expect(checkSignedLink(signed(), SECRET, BEFORE)).toBe('accepted');
    expect(checkSignedLink(signed(), SECRET, new Date(EXPIRES * 1000 - 1))).toBe('accepted');
    expect(checkSignedLink(signed(), SECRET, new Date(EXPIRES * 1000))).toBe('expired');
  });

  it('refuses a link with any part changed, added or taken away', () => {
    const genuine = signed();
    const changed: SignedLink[] = [
      { ...genuine, sourceId: 'source-b' },
      { ...genuine, entityType: 'kind-b' },
      { ...genuine, stableId: 'A-2' },
      { ...genuine, caseRef: 'CASE-2' },
      { ...genuine, expires: String(EXPIRES + 1) },
      { ...genuine, signature: signatureOf({ ...PARTS, stableId: 'A-2' }, SECRET) },
      { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1', expires: genuine.expires, signature: genuine.signature },
      signed(PARTS, OTHER),
    ];
    for (const link of changed) expect(checkSignedLink(link, SECRET, BEFORE), JSON.stringify(link)).toBe('not-valid');
  });

  it('calls only a genuine link expired: a forged one past its expiry is not valid', () => {
    const later = new Date((EXPIRES + 1) * 1000);
    expect(checkSignedLink(signed(), SECRET, later)).toBe('expired');
    expect(checkSignedLink(signed(PARTS, OTHER), SECRET, later)).toBe('not-valid');
  });

  it('refuses one of the two without the other', () => {
    const { signature, ...noSignature } = signed();
    const { expires, ...noExpiry } = signed();
    expect(signature).toBeDefined();
    expect(expires).toBeDefined();
    expect(checkSignedLink(noSignature, SECRET, BEFORE)).toBe('not-valid');
    expect(checkSignedLink(noExpiry, SECRET, BEFORE)).toBe('not-valid');
  });

  it('takes a signature only in its one spelling', () => {
    const genuine = signed();
    const signature = genuine.signature ?? '';
    const last = 'AEIMQUYcgkosw048';
    // the same bytes under another last character, padded, or in the other alphabet
    const respelled = `${signature.slice(0, 42)}${String.fromCharCode(signature.charCodeAt(42) + 1)}`;
    expect(last).toContain(signature[42]);
    expect(Buffer.from(respelled, 'base64url')).toEqual(Buffer.from(signature, 'base64url'));
    for (const other of [respelled, `${signature}=`, signature.slice(0, 42), `${signature}A`, '!'.repeat(43)]) {
      expect(checkSignedLink({ ...genuine, signature: other }, SECRET, BEFORE), other).toBe('not-valid');
    }
  });

  it('takes an expiry only as a whole number with no sign, space or leading zero, even where it was signed as written', () => {
    for (const expires of ['02000000000', '+2000000000', ' 2000000000', '2e9', '2000000000.0', '-1', '9007199254740993', '']) {
      expect(checkSignedLink(signed({ ...PARTS, expires }), SECRET, BEFORE), expires).toBe('not-valid');
    }
  });

  it('refuses a control character or half a surrogate pair, even where it was signed', () => {
    for (const parts of [{ ...PARTS, caseRef: 'a\nb' }, { ...PARTS, stableId: 'a\u0000' }, { ...PARTS, stableId: 'a\ud800' }, { ...PARTS, caseRef: '\udc00' }]) {
      expect(checkSignedLink(signed(parts), SECRET, BEFORE)).toBe('not-valid');
    }
    expect(checkSignedLink(signed({ ...PARTS, stableId: 'a😀' }), SECRET, BEFORE)).toBe('accepted');
  });
});

describe('the secret of signed links', () => {
  const from = (value: string | undefined) => readLinkSecret('LINK_SECRET', { LINK_SECRET: value });

  it('is base64 of 32 bytes or more, padded or not', () => {
    for (const length of [32, 33, 64]) {
      const text = Buffer.alloc(length, 7).toString('base64');
      expect(from(text)).toHaveLength(length);
      expect(from(text.replace(/=+$/, ''))).toHaveLength(length);
    }
  });

  it('is nothing when unset, empty, short, not base64 or spelled a second way', () => {
    const text = Buffer.alloc(32, 7).toString('base64');
    for (const value of [undefined, '', Buffer.alloc(31, 7).toString('base64'), `${text}\n`, `${text}=`, `-${text.slice(1)}`, `${text.slice(0, 42)}d=`, 'not base64 at all, though long enough to be one']) {
      expect(from(value), value ?? 'unset').toBeUndefined();
    }
  });
});

describe('the example of the documentation', () => {
  it('computes the documented signature from the documented values', () => {
    const secret = readLinkSecret('NEBURYX_LINK_SECRET', { NEBURYX_LINK_SECRET: 'c3ludGhldGljLWV4YW1wbGUtc2VjcmV0LTMyLWJ5dGU=' });
    const parts: LinkParts = { sourceId: 'claims', entityType: 'Kund:in', stableId: 'Zoë/42', expires: '1893456000' };
    expect(secret).toBeDefined();
    if (secret === undefined) return;
    expect(signedTextOf(parts)).toBe('neburyx-link-v16:claims7:Kund:in7:Zoë/420:10:1893456000');
    expect(signatureOf(parts, secret)).toBe('-hj3Lyme3v0j4HWU4FSLPX0xo2CsfkybBnr2O3GbMjk');
  });
});
