import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { IDLE_IN_TRANSACTION_TIMEOUT_MS, type ExtensionCommand } from '@neburyx/contracts';
import type pg from 'pg';
import { MAX_LOG_FILES, createAnchorIndex, readAnchorFile, type AnchorIndexBuilder } from './anchor-log.js';
import { isoOfMicros } from './event-lines.js';
import { MAX_PUBLIC_KEYS } from './seal-proof.js';
import { MAX_TIME_MICROS, MIN_TIME_MICROS, microsOfTimeForm } from './time-forms.js';
import { verifyAuditRange, type VerifyOptions } from './verify-audit.js';
import { AuditVerifyError, type AuditVerification, type Finding } from './verify-findings.js';

export const VERIFY_AUDIT_USAGE = 'usage: neburyx verify-audit [--from <time>] [--to <time>] [--public-key <key-file>]... [--log <log-file>]...\n';

/** The exit codes of the command: verified, a mismatch, and a check that could not be made. */
export const VERIFY_AUDIT_EXIT = { verified: 0, mismatch: 1, notChecked: 2 } as const;

export const MAX_KEY_FILE_BYTES = 64 * 1024;

const FROM_FLAG = '--from';
const TO_FLAG = '--to';
const KEY_FLAG = '--public-key';
const LOG_FLAG = '--log';
const READ_ONLY_WITHOUT_BLOCKING = constants.O_RDONLY | constants.O_NONBLOCK;

export interface VerifyAuditIo {
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
}

type ReadKeyFile = (path: string) => Promise<Uint8Array>;

export interface VerifyAuditDeps {
  /** Runs the check; the command never opens a database itself. */
  readonly verify: (options: VerifyOptions) => Promise<AuditVerification>;
  readonly readKeyFile?: ReadKeyFile;
  readonly readLog?: (path: string, index: AnchorIndexBuilder) => Promise<void>;
}

/** Reads a regular file of at most the size limit, checking the type and the size on the handle that is read. */
export const readKeyFile: ReadKeyFile = async (path) => {
  const handle = await open(path, READ_ONLY_WITHOUT_BLOCKING);
  try {
    if (!(await handle.stat()).isFile()) throw new Error('not a regular file');
    const buffer = Buffer.alloc(MAX_KEY_FILE_BYTES + 1);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (size > MAX_KEY_FILE_BYTES) throw new Error('too large');
    }
    return buffer.subarray(0, size);
  } finally {
    await handle.close();
  }
};

interface FileArgument {
  readonly path: string;
  /** The place of the flag among the arguments, counted from 1. */
  readonly position: number;
}

interface VerifyAuditArguments {
  readonly fromMicros?: bigint;
  readonly toMicros?: bigint;
  readonly keyFiles: readonly FileArgument[];
  readonly logFiles: readonly FileArgument[];
}

export type ParsedArguments = { readonly ok: true; readonly value: VerifyAuditArguments } | { readonly ok: false; readonly problem: string };

const isValue = (value: string | undefined): value is string => value !== undefined && value !== '' && !value.startsWith('--');

/**
 * Reads `[--from <time>] [--to <time>] [--public-key <file>]... [--log <file>]...`, in any order.
 * A time is `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS[.ffffff]Z`, in UTC, in the years 0001 to 9999. The problem is a fixed sentence that holds none of the text given.
 */
export function parseVerifyAuditArgs(args: readonly string[]): ParsedArguments {
  let fromMicros: bigint | undefined;
  let toMicros: bigint | undefined;
  const keyFiles: FileArgument[] = [];
  const logFiles: FileArgument[] = [];
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (flag !== FROM_FLAG && flag !== TO_FLAG && flag !== KEY_FLAG && flag !== LOG_FLAG) return { ok: false, problem: 'an argument is not one this command takes' };
    if (!isValue(value)) return { ok: false, problem: `${flag} has no value` };
    if (flag === FROM_FLAG || flag === TO_FLAG) {
      if ((flag === FROM_FLAG ? fromMicros : toMicros) !== undefined) return { ok: false, problem: `${flag} is given more than once` };
      const micros = microsOfTimeForm(value);
      if (micros === undefined) return { ok: false, problem: `${flag} is not a time: use YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ, in UTC, years 0001 to 9999` };
      if (flag === FROM_FLAG) fromMicros = micros;
      else toMicros = micros;
    } else {
      (flag === KEY_FLAG ? keyFiles : logFiles).push({ path: value, position: index + 1 });
    }
  }
  if (keyFiles.length > MAX_PUBLIC_KEYS) return { ok: false, problem: `${KEY_FLAG} is given more than ${MAX_PUBLIC_KEYS} times` };
  if (logFiles.length > MAX_LOG_FILES) return { ok: false, problem: `${LOG_FLAG} is given more than ${MAX_LOG_FILES} times` };
  if (fromMicros !== undefined && toMicros !== undefined && fromMicros >= toMicros) return { ok: false, problem: `${FROM_FLAG} is not before ${TO_FLAG}` };
  return { ok: true, value: { ...(fromMicros === undefined ? {} : { fromMicros }), ...(toMicros === undefined ? {} : { toMicros }), keyFiles, logFiles } };
}

const countsOf = (finding: Extract<Finding, { stored: number }>): string => `sealed ${finding.stored}, found ${finding.found}`;

function sentenceOf(finding: Finding): string {
  switch (finding.code) {
    case 'seal-malformed':
      return 'the seal is not a seal: a field is missing or cannot be right';
    case 'seal-premature':
      return 'the seal covers a window that had not ended by the time of the database, or was written before its window ended';
    case 'seal-missing':
      return 'the seal is not in the table';
    case 'window-gap':
      return 'the window does not begin where the window of the seal before it ended';
    case 'chain-broken':
      return 'the seal does not link to the hash of the seal before it';
    case 'seal-changed':
      return 'the seal does not match its own hash';
    case 'events-changed':
      return `the events of the window were changed after they were sealed (${countsOf(finding)})`;
    case 'events-missing':
      return `events of the window were removed after they were sealed (${countsOf(finding)})`;
    case 'events-added':
      return `events were added to the window after it was sealed (${countsOf(finding)})`;
    case 'events-before-chain':
      return `${finding.found} events lie before the first seal`;
    case 'signature-missing':
      return 'the seal has no signature, and public keys were given';
    case 'signature-invalid':
      return 'no given public key made the signature of the seal';
    case 'anchor-missing':
      return 'the logs hold no line for the seal';
    case 'anchor-mismatch':
      return 'the logs hold a different hash or window end for the seal, more than one line for it, or the table holds it with bounds the logs do not give';
  }
}

/** A time too large to write as a date is said so and never thrown on. */
const timeText = (micros: bigint): string => (micros < MIN_TIME_MICROS || micros >= MAX_TIME_MICROS ? 'a time out of range' : isoOfMicros(micros));

function findingLine(finding: Finding): string {
  const subject = finding.seq === null ? 'trail' : `seal ${finding.seq}`;
  const window = finding.windowStartMicros !== null && finding.windowEndMicros !== null ? ` (window ${timeText(finding.windowStartMicros)} to ${timeText(finding.windowEndMicros)})` : '';
  return `  ${subject}${window}: ${finding.code}: ${sentenceOf(finding)}\n`;
}

function passText(result: Extract<AuditVerification, { outcome: 'ok' }>): string {
  const { seals: notChecked, months } = result.eventsNotChecked;
  const lines = ['PASS', `range: seal ${result.firstSeq} to seal ${result.lastSeq} (${result.sealsChecked} seals)`, 'chain: ok'];
  lines.push(`events: checked against ${result.sealsChecked - notChecked} seals`);
  lines.push(notChecked === 0 ? 'months not kept: none' : `months not kept: ${months.join(', ')} (${notChecked} seals were verified from the seals alone)`);
  if (result.firstSeq > 1n) lines.push(`not checked: whatever the table holds for the seals before seal ${result.firstSeq} (positions 1 to ${result.firstSeq - 1n}); the chain was started from the stored seal ${result.firstSeq - 1n}`);
  lines.push(result.signaturesChecked ? `signatures: checked on ${result.sealsChecked} seals` : `signatures: not checked (no ${KEY_FLAG} given)`);
  lines.push(result.anchorsChecked ? `anchors: matched ${result.sealsChecked} seals` : `anchors: not checked (no ${LOG_FLAG} given)`);
  lines.push('');
  return lines.join('\n');
}

const NOTHING_TO_CHECK: Readonly<Record<'held' | 'empty', string>> = {
  held: 'no seal lies in the range, and the trail holds events: nothing was checked\n',
  empty: 'no seal lies in the range, and the trail holds no events: nothing was checked\n',
};

const ERROR_SENTENCES: Readonly<Record<AuditVerifyError['code'], string>> = {
  VERIFY_FAILED: 'the audit trail could not be read for the check\n',
  KEY_INVALID: `a file given with ${KEY_FLAG} does not hold an Ed25519 public key in PEM form (BEGIN PUBLIC KEY)\n`,
  LOG_UNREADABLE: `a file given with ${LOG_FLAG} cannot be read\n`,
  LOG_TOO_LARGE: 'the logs given hold more seals, or more different lines for one seal, than a check takes: give the logs of the range\n',
  OPTIONS_INVALID: 'the check could not be made\n',
};

const unreadable = (flag: string, file: FileArgument): string => `${flag} (argument ${file.position}) cannot be read: it is missing, not a regular file, not readable or too large\n`;

async function readKeys(files: readonly FileArgument[], read: ReadKeyFile, io: VerifyAuditIo): Promise<readonly string[] | undefined> {
  const keys: string[] = [];
  for (const file of files) {
    try {
      keys.push(Buffer.from(await read(file.path)).toString('utf8'));
    } catch {
      io.stderr.write(unreadable(KEY_FLAG, file));
      return undefined;
    }
  }
  return keys;
}

async function readLogs(files: readonly FileArgument[], read: NonNullable<VerifyAuditDeps['readLog']>, io: VerifyAuditIo): Promise<AnchorIndexBuilder | undefined | 'none'> {
  if (files.length === 0) return 'none';
  const index = createAnchorIndex();
  for (const file of files) {
    try {
      await read(file.path, index);
    } catch (error) {
      io.stderr.write(error instanceof AuditVerifyError && error.code === 'LOG_TOO_LARGE' ? ERROR_SENTENCES.LOG_TOO_LARGE : unreadable(LOG_FLAG, file));
      return undefined;
    }
  }
  return index;
}

/** Exit `0` is verified, `1` a mismatch, `2` a check that could not be made. Neither stream ever holds an event value, a hash, a signature, a log line or a key. */
export async function runVerifyAuditCommand(args: readonly string[], io: VerifyAuditIo, deps: VerifyAuditDeps): Promise<number> {
  const parsed = parseVerifyAuditArgs(args);
  if (!parsed.ok) {
    io.stderr.write(`${parsed.problem}\n${VERIFY_AUDIT_USAGE}`);
    return VERIFY_AUDIT_EXIT.notChecked;
  }
  try {
    const keys = await readKeys(parsed.value.keyFiles, deps.readKeyFile ?? readKeyFile, io);
    if (keys === undefined) return VERIFY_AUDIT_EXIT.notChecked;
    const anchors = await readLogs(parsed.value.logFiles, deps.readLog ?? readAnchorFile, io);
    if (anchors === undefined) return VERIFY_AUDIT_EXIT.notChecked;
    const result = await deps.verify({
      ...(parsed.value.fromMicros === undefined ? {} : { fromMicros: parsed.value.fromMicros }),
      ...(parsed.value.toMicros === undefined ? {} : { toMicros: parsed.value.toMicros }),
      ...(keys.length > 0 ? { publicKeys: keys } : {}),
      ...(anchors === 'none' ? {} : { anchors }),
    });
    if (result.outcome === 'ok') {
      io.stdout.write(passText(result));
      return VERIFY_AUDIT_EXIT.verified;
    }
    if (result.outcome === 'findings') {
      io.stdout.write(`FAIL\n${result.findings.map(findingLine).join('')}seals checked before the first finding: ${result.sealsCheckedBefore}\n`);
      return VERIFY_AUDIT_EXIT.mismatch;
    }
    io.stderr.write(NOTHING_TO_CHECK[result.trailHoldsEvents ? 'held' : 'empty']);
    return VERIFY_AUDIT_EXIT.notChecked;
  } catch (error) {
    io.stderr.write(error instanceof AuditVerifyError ? ERROR_SENTENCES[error.code] : 'the check could not be made\n');
    return VERIFY_AUDIT_EXIT.notChecked;
  }
}

/** The pool of the command: one connection to the application database, which the command closes. */
export type VerifyCommandPool = Pick<pg.Pool, 'connect' | 'end'> & { on(event: 'error', listener: () => void): unknown };

const COMMAND_STATEMENT_TIMEOUT_MS = 60_000;
const COMMAND_CONNECTION_TIMEOUT_MS = 10_000;
const CLOSE_FAILED_SENTENCE = 'the connection to the database could not be closed cleanly: the check is not reported\n';
const DATABASE_URL_SENTENCE = 'DATABASE_URL must hold the connection string of the application database (postgres:// or postgresql://)\n';

// as the application's own configuration reads it: the scheme, and every part a URL can hold percent-decodes
function isPostgresUrl(value: string | undefined): value is string {
  if (value === undefined) return false;
  try {
    const url = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) return false;
    for (const part of [url.username, url.password, url.hostname, url.pathname]) decodeURIComponent(part);
    return true;
  } catch {
    return false;
  }
}

/** Owns the connection: one pool of the login in `DATABASE_URL`, ended before anything is reported, so that a pool that cannot be closed is not reported as a pass. */
export function createVerifyAuditCommand(createPool: (config: pg.PoolConfig) => VerifyCommandPool): ExtensionCommand {
  return {
    name: 'verify-audit',
    usage: VERIFY_AUDIT_USAGE,
    run: async (args, env, io) => {
      const parsed = parseVerifyAuditArgs(args);
      if (!parsed.ok) {
        io.stderr.write(`${parsed.problem}\n${VERIFY_AUDIT_USAGE}`);
        return VERIFY_AUDIT_EXIT.notChecked;
      }
      const url = env['DATABASE_URL'];
      if (!isPostgresUrl(url)) {
        io.stderr.write(DATABASE_URL_SENTENCE);
        return VERIFY_AUDIT_EXIT.notChecked;
      }
      let pool: VerifyCommandPool | undefined;
      const held = { out: '', err: '' };
      const buffered = { stdout: { write: (text: string) => void (held.out += text) }, stderr: { write: (text: string) => void (held.err += text) } };
      const code = await runVerifyAuditCommand(args, buffered, {
        verify: (options) => {
          pool = createPool({
            connectionString: url,
            max: 1,
            connectionTimeoutMillis: COMMAND_CONNECTION_TIMEOUT_MS,
            statement_timeout: COMMAND_STATEMENT_TIMEOUT_MS,
            query_timeout: COMMAND_STATEMENT_TIMEOUT_MS,
            idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
          });
          pool.on('error', () => undefined);
          return verifyAuditRange(pool, options);
        },
      });
      try {
        await pool?.end();
      } catch {
        io.stderr.write(CLOSE_FAILED_SENTENCE);
        return VERIFY_AUDIT_EXIT.notChecked;
      }
      if (held.out !== '') io.stdout.write(held.out);
      if (held.err !== '') io.stderr.write(held.err);
      return code;
    },
  };
}
