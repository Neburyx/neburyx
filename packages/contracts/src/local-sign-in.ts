import { z } from 'zod';

const NAME_MAX_CODE_POINTS = 254;
const PASSWORD_MAX_CODE_POINTS = 128;

const codePoints = (text: string): number => [...text].length;

/** A name of any characters is taken: one that cannot be a sign-in name is answered as an unknown one. */
export const localLoginRequestSchema = z.strictObject({
  name: z.string().min(1).refine((name) => codePoints(name) <= NAME_MAX_CODE_POINTS),
  password: z.string().min(1).refine((password) => codePoints(password.normalize('NFC')) <= PASSWORD_MAX_CODE_POINTS),
});

export type LocalLoginRequest = z.infer<typeof localLoginRequestSchema>;

const challengeSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const localLoginResponseSchema = z.strictObject({ challenge: challengeSchema });

export type LocalLoginResponse = z.infer<typeof localLoginResponseSchema>;

/** Any short text is taken for a code: one that is not six digits is a wrong one, and uses the challenge up like any other. */
export const localMfaRequestSchema = z.strictObject({ challenge: challengeSchema, code: z.string().max(32) });

export type LocalMfaRequest = z.infer<typeof localMfaRequestSchema>;

/** `POST /v1/me/password`. The current password and the code are refused by shape when they cannot be either; the new password is judged by the password rule, which names what is wrong. */
export const changePasswordRequestSchema = z.strictObject({
  currentPassword: z.string().min(1).refine((password) => codePoints(password.normalize('NFC')) <= PASSWORD_MAX_CODE_POINTS),
  code: z.string().regex(/^\d{6}$/),
  newPassword: z.string(),
});

export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;
