/** A refusal at start-up: one plain sentence that names the setting and the destination, and never a value from the file. */
export class LookupConfigError extends Error {
  constructor(sentence: string) {
    super(`invalid configuration: NEBURYX_LOOKUP_CONFIG ${sentence}`);
  }
}
