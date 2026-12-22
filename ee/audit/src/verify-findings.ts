export const FINDING_CODES = [
  'seal-malformed',
  'seal-premature',
  'seal-missing',
  'window-gap',
  'chain-broken',
  'seal-changed',
  'events-changed',
  'events-missing',
  'events-added',
  'events-before-chain',
  'signature-missing',
  'signature-invalid',
  'anchor-missing',
  'anchor-mismatch',
] as const;

export type FindingCode = (typeof FINDING_CODES)[number];

interface FindingPlace {
  readonly seq: bigint | null;
  readonly windowStartMicros: bigint | null;
  readonly windowEndMicros: bigint | null;
}

type CountedEventsCode = 'events-changed' | 'events-missing' | 'events-added';

/** What a check found about one seal or about the trail around it. It never holds an event, a hash or a signature; counts are exact. */
export type Finding =
  | (FindingPlace & { readonly code: CountedEventsCode; readonly stored: number; readonly found: number })
  | (FindingPlace & { readonly code: 'events-before-chain'; readonly found: number })
  | (FindingPlace & { readonly code: Exclude<FindingCode, CountedEventsCode | 'events-before-chain'> });

/** The seals whose events were not read because the month they fall in is no longer kept, and those months as `YYYY-MM`. */
export interface EventsNotChecked {
  readonly seals: number;
  readonly months: readonly string[];
}

export type AuditVerification =
  | {
      readonly outcome: 'ok';
      /** Only for a check with a signing date: how many seals of the range were let off their signature, and whether a later signed seal holds them (true with none let off). */
      readonly signing?: { readonly excused: number; readonly vouched: boolean };
      readonly sealsChecked: number;
      readonly firstSeq: bigint;
      readonly lastSeq: bigint;
      /** The hash of the last seal checked, as the check's own snapshot read it. */
      readonly lastSealHash: Buffer;
      readonly eventsNotChecked: EventsNotChecked;
      readonly signaturesChecked: boolean;
      readonly anchorsChecked: boolean;
    }
  | { readonly outcome: 'findings'; readonly findings: readonly Finding[]; readonly sealsCheckedBefore: number }
  | { readonly outcome: 'nothing-to-check'; readonly trailHoldsEvents: boolean };

export type AuditVerifyErrorCode = 'VERIFY_FAILED' | 'KEY_INVALID' | 'LOG_UNREADABLE' | 'LOG_TOO_LARGE' | 'OPTIONS_INVALID';

const MESSAGES: Readonly<Record<AuditVerifyErrorCode, string>> = {
  VERIFY_FAILED: 'the audit trail could not be read for the check',
  KEY_INVALID: 'a public key given for the check cannot be used',
  LOG_UNREADABLE: 'a log file given for the check could not be read',
  LOG_TOO_LARGE: 'the logs given for the check hold more seals, or more different lines for one seal, than a check takes',
  OPTIONS_INVALID: 'the options given for the check are not valid',
};

/** A check that could not be made: a fixed code and message, never an address, a login, a value or the driver's text. */
export class AuditVerifyError extends Error {
  readonly code: AuditVerifyErrorCode;

  constructor(code: AuditVerifyErrorCode) {
    super(MESSAGES[code]);
    this.code = code;
  }
}
