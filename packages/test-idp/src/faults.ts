import { decodeJwt, decodeProtectedHeader, generateKeyPair, SignJWT, type JWK, type JWTPayload, importJWK } from 'jose';

export type Fault = 'wrong-issuer' | 'wrong-audience' | 'wrong-nonce' | 'unpublished-key' | 'expired' | 'silent-token';

type TokenFault = Exclude<Fault, 'silent-token'>;

const HOUR = 3600;

const CHANGES: Readonly<Record<TokenFault, (claims: JWTPayload) => JWTPayload>> = {
  'wrong-issuer': (claims) => ({ ...claims, iss: `${claims.iss}/other` }),
  'wrong-audience': (claims) => ({ ...claims, aud: 'another-client' }),
  'wrong-nonce': (claims) => ({ ...claims, nonce: 'another-nonce' }),
  'unpublished-key': (claims) => claims,
  expired: (claims) => ({ ...claims, iat: (claims.iat ?? 0) - 2 * HOUR, exp: (claims.exp ?? 0) - 2 * HOUR }),
};

export async function spoil(idToken: string, fault: TokenFault, published: JWK): Promise<string> {
  const { kid, alg = 'RS256' } = decodeProtectedHeader(idToken);
  const key = fault === 'unpublished-key' ? (await generateKeyPair(alg)).privateKey : await importJWK(published, alg);
  return new SignJWT(CHANGES[fault](decodeJwt(idToken))).setProtectedHeader({ alg, kid }).sign(key);
}
