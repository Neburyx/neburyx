import { isDeepStrictEqual } from 'node:util';
import { readPack } from '@neburyx/ee-evidence';
import { z } from 'zod';
import { sentinelsIn } from './masking-sweep.js';

export interface Answer {
  readonly name: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, unknown>>;
  /** The body as text; of a zip, the text of every file it holds. */
  readonly body: string;
  /** How many rows of the source's answers to this request held a hidden record, or would have. */
  readonly hidden: number;
}

export interface Drive {
  readonly answers: readonly Answer[];
  readonly kept: Readonly<Record<string, unknown>>;
  /** What is looked through but not compared, because how much there is of it depends on timing. */
  readonly seen?: Readonly<Record<string, unknown>>;
}

interface Responded {
  readonly statusCode: number;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly body: string;
  readonly rawPayload: Buffer;
}

/** A zip is read file by file, so nothing is looked for in packed bytes. */
function textOf(response: Responded): string {
  if (!response.rawPayload.subarray(0, 4).equals(Buffer.from('PK\u0003\u0004'))) return response.body;
  return readPack(response.rawPayload)
    .files.map((file) => `== ${file.name}\n${Buffer.from(file.bytes).toString('utf8')}`)
    .join('\n');
}

export function recorder(returned: () => number) {
  const answers: Answer[] = [];
  return {
    answers,
    async asks<T extends Responded>(name: string, request: () => Promise<T>): Promise<T> {
      const before = returned();
      const response = await request();
      answers.push({ name, status: response.statusCode, headers: response.headers, body: textOf(response), hidden: returned() - before });
      return response;
    },
  };
}

/** Where a drive holds any of these texts, as they are or inside the base64 of a cursor or a token. */
export function holding(known: readonly string[], drive: Drive): string[] {
  const holds = (text: string): boolean => sentinelsIn('', text, known).length > 0;
  return [...drive.answers.filter((answer) => holds(answer.body) || holds(JSON.stringify(answer.headers))).map((answer) => `the answer of ${answer.name}`), ...Object.entries({ ...drive.kept, ...drive.seen }).filter(([, kept]) => holds(JSON.stringify(kept) ?? '')).map(([where]) => where)];
}

/** Fields that differ between any two drives: ids, and how long things took. */
const VOLATILE_KEYS = new Set(['time', 'pid', 'hostname', 'reqId', 'traceId', 'responseTime', 'durationMs', 'elapsedMs', 'timeMs', 'latencyMs', 'stack', 'expiresAtMs', 'leaseUntilMs', 'startedAtMs', 'endedAtMs', 'runShortId']);

/** IDs, times and hashes over them, which differ between any two drives. */
const VOLATILE_TEXT: readonly (readonly [RegExp, string])[] = [
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID'],
  [/\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})?|\d{1,2} \w{3} \d{4}, [\d:]{8} UTC|\d{8}T\d{6}Z/g, 'TIME'],
  // a token of a time and its signature, and one sealed under a key with a new nonce each time
  [/\b\d{13}\.(?:[A-Za-z0-9_-]+\.)?[0-9a-f]{64}\b/g, 'TOKEN'],
  [/\bv1\.[0-9a-f]{8}\.[A-Za-z0-9_.-]+/g, 'SEALED'],
  [/\b[0-9a-f]{64}\b/g, 'HASH'],
  [/\b(toolu|msg)_[A-Za-z0-9_]+/g, '$1'],
];

const parsed = (text: string): unknown => {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
};

/** A signed cursor is compared by what it holds, without its signature and the times in it. */
const CURSOR = /^v1\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/;
const CURSOR_TIMES = new Set(['exp', 'iat', 'expiresAt', 'issuedAt']);

/** A value as two drives may be compared: JSON inside text is read (a body, a line of a stream or of a log, a request to the model), and what differs from run to run is replaced. */
function comparable(value: unknown): unknown {
  if (typeof value === 'string') {
    const cursor = CURSOR.exec(value);
    const held = cursor === null ? undefined : parsed(Buffer.from(cursor[1] ?? '', 'base64url').toString('utf8'));
    if (typeof held === 'object' && held !== null) return { cursor: comparable(Object.fromEntries(Object.entries(held).filter(([key]) => !CURSOR_TIMES.has(key)))) };
    const json = /^\s*[[{]/.test(value) ? parsed(value) : undefined;
    if (json !== undefined) return comparable(json);
    if (value.includes('\n')) return value.split('\n').map((line) => (/^\s*[[{]/.test(line) && parsed(line) !== undefined ? comparable(parsed(line)) : replaced(line)));
    return replaced(value);
  }
  if (value instanceof Map) return comparable([...value.entries()]);
  if (Array.isArray(value)) return value.map(comparable);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !VOLATILE_KEYS.has(key)).map(([key, entry]) => [replaced(key), comparable(entry)]));
}

const replaced = (text: string): string => VOLATILE_TEXT.reduce((result, [pattern, by]) => result.replace(pattern, by), text);

/** The headers that say when an answer was sent and how long it is in bytes, which its body is compared for. */
const UNSTABLE_HEADERS = new Set(['date', 'content-length']);
export const stable = (headers: Readonly<Record<string, unknown>>) => Object.fromEntries(Object.entries(headers).filter(([name]) => !UNSTABLE_HEADERS.has(name)));

const answeredAs = (drive: Drive, among: ReadonlySet<string>) => drive.answers.filter((answer) => among.has(answer.name)).map((answer) => ({ name: answer.name, status: answer.status, headers: comparable(stable(answer.headers)), body: comparable(answer.body) }));

/** What two drives do not have alike: the answers by the name of their request (only the ones `among` names, when it is given), and what was kept. */
export function differing(one: Drive, other: Drive, among?: ReadonlySet<string>): string[] {
  const names = new Set(among ?? [...one.answers, ...other.answers].map((answer) => answer.name));
  const answers = [...names].filter((name) => !isDeepStrictEqual(answeredAs(one, new Set([name])), answeredAs(other, new Set([name])))).map((name) => `the answer of ${name}`);
  if (among !== undefined) return answers;
  const places = new Set([...Object.keys(one.kept), ...Object.keys(other.kept)]);
  return [...answers, ...[...places].filter((where) => !isDeepStrictEqual(comparable(one.kept[where]), comparable(other.kept[where])))];
}

const failureShape = z.looseObject({ group: z.string(), code: z.string() });

const readShape = z.looseObject({
  error: z.looseObject({ code: z.unknown().optional() }).optional(),
  status: z.unknown().optional(),
  state: z.unknown().optional(),
  answered: z.looseObject({ outcome: z.unknown().optional() }).optional(),
  /** The groups of a search that could not be read, in the first answer and in the next page of one group. */
  failures: z.array(failureShape).optional(),
  failure: failureShape.optional(),
});

const lastEventShape = z.looseObject({ event: z.string().optional(), code: z.string().optional(), answer: z.looseObject({ status: z.string().optional() }).optional() });

/** What a stream ended with: the code of its error, or the status of its answer. */
function ending(body: string): string | undefined {
  const last = lastEventShape.safeParse(parsed(body.trim().split('\n').at(-1) ?? ''));
  if (!last.success) return undefined;
  return last.data.event === 'error' ? last.data.code : last.data.answer?.status;
}

/** The status of each request in order, with what says how far it got: the code of a refusal, the state an answer names, and the groups of a search that failed. */
export function outcomes(drive: Drive): string[] {
  return drive.answers.map(({ name, status, body }) => {
    const shaped = readShape.safeParse(parsed(body));
    if (!shaped.success) return [`${name}: ${status}`, ending(body)].filter((part) => part !== undefined).join(' ');
    const read = shaped.data;
    const failed = [...(read.failures ?? []), ...(read.failure === undefined ? [] : [read.failure])].map(({ group, code }) => `without ${group} ${code}`);
    return [`${name}: ${status}`, read.error?.code, read.status, read.state, read.answered?.outcome, ...failed].filter((part) => typeof part === 'string').join(' ');
  });
}

export const given = (drive: Drive): string[] => drive.answers.filter((answer) => answer.hidden > 0).map((answer) => answer.name);
