const KEY_BYTES = 32;
const BASE64_OF_32_BYTES = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;

/** The key from the environment variable a setting names; undefined when the variable is unset or does not hold 32 bytes in base64. */
export function readTotpKey(variable: string, environment: Readonly<Record<string, string | undefined>>): Buffer | undefined {
  const text = environment[variable];
  if (text === undefined || !BASE64_OF_32_BYTES.test(text)) return undefined;
  const key = Buffer.from(text, 'base64');
  return key.length === KEY_BYTES ? key : undefined;
}
