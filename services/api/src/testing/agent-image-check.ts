import type { AGENT_RUN_ENDED_STATES } from '@neburyx/contracts';
import { dockerOk } from '../image/docker.js';

/** The loopback address of a running container's API, from the host port its 8080 is published on. */
export async function containerUrl(container: string): Promise<string> {
  if (container === '') throw new Error('NEBURYX_AGENT_IMAGE_CONTAINER names no container: start the built image first, then run this check against it');
  const port = await dockerOk(['port', container, '8080/tcp']);
  return `http://127.0.0.1:${port.split('\n')[0]?.split(':').pop()}`;
}

/** One start of a split: its own ID and the stable ID of the entity it starts from. No label: the check never reads one. */
export interface StartCandidate {
  readonly position: number;
  readonly startId: string;
  readonly stableId: string;
}

/** The starts of a split file, in its own order: a header line, then one `startId,stableId` row per start. */
export function startsOf(text: string): readonly StartCandidate[] {
  const [header, ...lines] = text.split(/\r?\n/u).filter((line) => line.trim() !== '');
  if (header?.split(',').length !== 2) throw new Error('a split file has a header of two columns');
  return lines.map((line, position) => {
    const [startId, stableId, extra] = line.split(',');
    if (startId === undefined || startId === '' || stableId === undefined || stableId === '' || extra !== undefined) throw new Error(`row ${position + 1} of the split has not two columns`);
    return { position, startId, stableId };
  });
}

/** How a run from one start ended, or `skipped` when the start was not run (an investigation of it already existed, so the check left it alone). */
export type StartEnd = (typeof AGENT_RUN_ENDED_STATES)[number] | 'skipped';

export interface ChosenStarts {
  readonly positive?: StartCandidate;
  readonly empty?: StartCandidate;
  readonly ends: readonly StartEnd[];
}

/**
 * Chooses a start whose run ends `finished` and one whose run ends `found-nothing`, judging each start only by how its run ends, in the split's order, one at a time, and stopping when both are found or after `max` starts.
 * A candidate carries no label, so the choice cannot use one.
 */
export async function chooseStarts(candidates: readonly StartCandidate[], judge: (start: StartCandidate) => Promise<StartEnd>, max: number): Promise<ChosenStarts> {
  let positive: StartCandidate | undefined;
  let empty: StartCandidate | undefined;
  const ends: StartEnd[] = [];
  for (const start of candidates.slice(0, max)) {
    if (positive !== undefined && empty !== undefined) break;
    const end = await judge(start);
    ends.push(end);
    if (end === 'finished') positive ??= start;
    if (end === 'found-nothing') empty ??= start;
  }
  return { ...(positive === undefined ? {} : { positive }), ...(empty === undefined ? {} : { empty }), ends };
}

/** The audit actions of the model-call family: the AI case summary, Ask and every action of the assistant's turns but the tool step, which an agent run writes too and which is judged by its kind. */
const MODEL_CALL_ACTION_PREFIXES = ['ai.', 'ask.', 'assistant.'] as const;
const TOOL_STEP_ACTION = 'assistant.turn.step';
/** The members of an event's detail that only a model-backed feature writes. */
const MODEL_CALL_DETAIL_MEMBERS = ['ai', 'summary', 'askRun', 'turn'] as const;
/** The kinds of tool an agent run's step may have; a tool step of any other kind belongs to a model-backed turn. */
const AGENT_STEP_KINDS = ['read', 'analysis', 'pattern', 'screening'] as const;

export interface AuditRowOf {
  readonly action: string;
  readonly detail: unknown;
}

function nestedSignals(value: unknown, path: string): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => nestedSignals(item, `${path}[${index}]`));
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, member]) => {
    const here = path === '' ? key : `${path}.${key}`;
    const own = key === 'modelRef' ? [`${here} present`] : key === 'modelCalls' && typeof member === 'number' && member > 0 ? [`${here} = ${member}`] : [];
    return [...own, ...nestedSignals(member, here)];
  });
}

const HAS_LETTER = /\p{L}/u;
const VALUE_MIN_LENGTH = 4;

/** The values of an element's properties that can be looked for in text: unmasked strings of at least four characters with a letter, other than its stable ID, which the API returns as a reference by design. */
export function searchableValues(properties: readonly { readonly value?: unknown; readonly masked: boolean }[], stableId: string): readonly string[] {
  return properties.flatMap((property) =>
    !property.masked && typeof property.value === 'string' && property.value.length >= VALUE_MIN_LENGTH && HAS_LETTER.test(property.value) && property.value !== stableId ? [property.value] : [],
  );
}

/** Every string of a JSON value, at any depth; a line of a log that is not JSON counts as one string. */
export function stringsOf(value: unknown): readonly string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(stringsOf);
  return [];
}

/** The strings of a log, one JSON object per line. */
export function logStrings(log: string): readonly string[] {
  return log
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        return stringsOf(JSON.parse(line) as unknown);
      } catch {
        return [line];
      }
    });
}

/** How many of the values appear inside any of the strings: a count only, so a failure never prints a value. */
export function valuesFound(values: readonly string[], strings: readonly string[]): number {
  return values.filter((value) => strings.some((text) => text.includes(value))).length;
}

/** Every sign of a model call in a set of audit rows, one line each naming the action and what showed it; empty when there is none. Names and codes only, never a value. */
export function modelCallSignals(rows: readonly AuditRowOf[]): readonly string[] {
  return rows.flatMap((row) => {
    const signals: string[] = [];
    if (row.action !== TOOL_STEP_ACTION && MODEL_CALL_ACTION_PREFIXES.some((prefix) => row.action.startsWith(prefix))) signals.push('action of the model-call family');
    const detail = typeof row.detail === 'object' && row.detail !== null ? (row.detail as Record<string, unknown>) : {};
    for (const member of MODEL_CALL_DETAIL_MEMBERS) if (member in detail) signals.push(`detail.${member} present`);
    const step = detail['step'];
    const kind = typeof step === 'object' && step !== null ? (step as Record<string, unknown>)['kind'] : undefined;
    if (row.action === TOOL_STEP_ACTION && !(typeof kind === 'string' && (AGENT_STEP_KINDS as readonly string[]).includes(kind))) signals.push(`detail.step.kind = ${String(kind)}`);
    signals.push(...nestedSignals(detail, 'detail'));
    return signals.map((signal) => `${row.action}: ${signal}`);
  });
}
