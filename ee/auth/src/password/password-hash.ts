import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

export interface Argon2Parameters {
  readonly memoryKiB: number;
  readonly passes: number;
  readonly lanes: number;
}

/** @public read by the test of the parameters */
export const PASSWORD_PARAMETERS: Argon2Parameters = { memoryKiB: 19 * 1024, passes: 2, lanes: 1 };

const SALT_BYTES = 16;
const HASH_BYTES = 32;
/** A stored string that asks for more than this is refused rather than computed. */
const LIMITS = { memoryKiB: 256 * 1024, passes: 16, lanes: 16 };
const ENCODED = /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{11,86})\$([A-Za-z0-9+/]{22,86})$/;

const derive = (password: string, salt: Buffer, parameters: Argon2Parameters, length: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const options = { message: Buffer.from(password.normalize('NFC'), 'utf8'), nonce: salt, memory: parameters.memoryKiB, passes: parameters.passes, parallelism: parameters.lanes, tagLength: length };
    argon2('argon2id', options, (error, key) => {
      if (error === null) resolve(key);
      else reject(error);
    });
  });

const unpadded = (bytes: Buffer): string => bytes.toString('base64').replace(/=+$/, '');

const encoded = (parameters: Argon2Parameters, salt: Buffer, hash: Buffer): string =>
  `$argon2id$v=19$m=${parameters.memoryKiB},t=${parameters.passes},p=${parameters.lanes}$${unpadded(salt)}$${unpadded(hash)}`;

/** A stored string no password matches, which costs a verification what a real one costs. */
export function unmatchableHash(parameters: Argon2Parameters = PASSWORD_PARAMETERS): string {
  return encoded(parameters, randomBytes(SALT_BYTES), randomBytes(HASH_BYTES));
}

/** The string to store: the algorithm, its parameters, a fresh salt and the hash. */
export async function hashPassword(password: string, parameters: Argon2Parameters = PASSWORD_PARAMETERS): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(password, salt, parameters, HASH_BYTES);
  return encoded(parameters, salt, hash);
}

/** Verifies with the parameters the string carries; a string of another form verifies nothing. */
export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const match = ENCODED.exec(encoded);
  if (match === null) return false;
  const [, memory = '', passes = '', lanes = '', salt = '', hash = ''] = match;
  const parameters = { memoryKiB: Number(memory), passes: Number(passes), lanes: Number(lanes) };
  if (parameters.memoryKiB > LIMITS.memoryKiB || parameters.passes < 1 || parameters.passes > LIMITS.passes || parameters.lanes < 1 || parameters.lanes > LIMITS.lanes) return false;
  if (parameters.memoryKiB < 8 * parameters.lanes) return false;
  const expected = Buffer.from(hash, 'base64');
  return timingSafeEqual(expected, await derive(password, Buffer.from(salt, 'base64'), parameters, expected.length));
}
