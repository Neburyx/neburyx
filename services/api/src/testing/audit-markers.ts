import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';

/** The text every marker value holds. It has letters no hash, UUID or code of the product can hold in this order. */
export const MARKER = 'qzmk';
export const marked = (text: string): string => `${MARKER}-${text}`;

const percentDecoded = (text: string): string => text.replace(/%([0-9a-f]{2})/gi, (_all, code: string) => String.fromCharCode(Number.parseInt(code, 16)));
const base64Decoded = (text: string): string[] => [...text.matchAll(/[A-Za-z0-9+/_-]{6,}={0,2}/g)].map(([run]) => Buffer.from(run, 'base64').toString('utf8'));

function holds(text: string, markers: readonly string[]): boolean {
  const readings = [text, percentDecoded(text), ...base64Decoded(text)].map((reading) => reading.toLowerCase());
  return markers.some((marker) => readings.some((reading) => reading.includes(marker.toLowerCase())));
}

/** The paths of the fields of a value, their names among them, that hold a marker plainly, percent-encoded or in base64. */
export function markerPaths(value: unknown, markers: readonly string[], path = ''): string[] {
  if (typeof value === 'string') return holds(value, markers) ? [path] : [];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([name, held]) => {
    const inner = path === '' ? name : `${path}.${name}`;
    return [...(holds(name, markers) ? [`${inner} (field name)`] : []), ...markerPaths(held, markers, inner)];
  });
}

/** One sink for every writer a rig can be given, beside the lists of the rigs that keep their own. */
export function eventLog() {
  const own: AuditEvent[] = [];
  const lists: (readonly AuditEvent[])[] = [own];
  const sink: AuditSink = { record: (event) => Promise.resolve(void own.push(event)) };
  return { sink, add: (list: readonly AuditEvent[]) => void lists.push(list), all: (): AuditEvent[] => lists.flat() };
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const mapped = (record: Readonly<Record<string, unknown>>, change: (value: unknown, name: string) => unknown): Record<string, unknown> => Object.fromEntries(Object.entries(record).map(([name, value]) => [name, change(value, name)]));

function unmarked(value: unknown): unknown {
  if (typeof value === 'string') return value.replaceAll(`${MARKER}-`, '');
  if (Array.isArray(value)) return value.map(unmarked);
  return isRecord(value) ? mapped(value, unmarked) : value;
}

/** A row's own `id` and `endKey` are stable IDs, as the text properties of its nodes and relationships are what the source holds. */
function withMarkers(value: unknown, name = ''): unknown {
  if (typeof value === 'string') return name === 'id' || name === 'endKey' ? marked(value) : value;
  if (Array.isArray(value)) return value.map((each) => withMarkers(each));
  if (!isRecord(value)) return value;
  return mapped(value, (held, field) => (field === 'properties' && isRecord(held) ? mapped(held, (property) => (typeof property === 'string' ? marked(property) : property)) : withMarkers(held, field)));
}

/** A scripted source whose every stable ID and text property holds the marker: it is asked with the marker taken off and answers with it put on. */
export function markedSource(respond: (call: ExecuteCall) => Promise<ExecuteOutcome>): (call: ExecuteCall) => Promise<ExecuteOutcome> {
  return async (call) => {
    const outcome = await respond({ ...call, parameters: mapped(call.parameters, unmarked) });
    return outcome.status === 'rows' ? { ...outcome, rows: outcome.rows.map((row) => mapped(row, withMarkers)) } : outcome;
  };
}
