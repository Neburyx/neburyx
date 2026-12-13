import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const SECRET_BYTES = 20;
const STEP_MS = 30_000;
const DIGITS = 6;
const WINDOW_STEPS = [-1, 0, 1] as const;
const CODE_FORM = /^\d{6}$/;

export const newTotpSecret = (): Buffer => randomBytes(SECRET_BYTES);

export const totpStepAt = (at: Date): number => Math.floor(at.getTime() / STEP_MS);

/** The code of one time step (RFC 6238 with SHA-1, as authenticator apps use it). */
export function totpCode(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac.readUInt8(mac.length - 1) & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

/** The step, current or one either side, whose code this is; the latest one if two steps share it. */
export function matchTotpStep(secret: Buffer, code: string, at: Date): number | undefined {
  if (!CODE_FORM.test(code)) return undefined;
  const presented = Buffer.from(code, 'ascii');
  const current = totpStepAt(at);
  let matched: number | undefined;
  // every step is compared, so the time taken says nothing about which one matched
  for (const offset of WINDOW_STEPS) {
    if (timingSafeEqual(presented, Buffer.from(totpCode(secret, current + offset), 'ascii'))) matched = current + offset;
  }
  return matched;
}
