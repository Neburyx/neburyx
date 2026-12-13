/** The authenticator key setting of a test that starts in user-based mode: a synthetic key and the variable that holds it. */
export const TOTP_KEY_ENV = 'TEST_AUTHENTICATOR_KEY';
export const TOTP_KEY = Buffer.alloc(32, 7).toString('base64');
export const USER_BASED = { mode: 'user_based', totp_key_env: TOTP_KEY_ENV } as const;
export const TOTP_ENVIRONMENT = { [TOTP_KEY_ENV]: TOTP_KEY } as const;
