import { AppError } from '../errors.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { isPlainRelationship } from '../gate/normalize/edge.js';
import { isPlainNode } from '../gate/normalize/node.js';

/** What every value of a hidden record carries, so it is known wherever it turns up. */
const HIDDEN_MARK = 'Zqxhidden';

/** A node that carries the label of a restricted type, or a relationship of a restricted type. */
export type HiddenRecord = { readonly label: string } | { readonly relationshipType: string };

/** What a hidden record is known by: the mark its values carry, and its label or its type, since a record may be shown by that alone. */
export const knownBy = (record: HiddenRecord): readonly string[] => [HIDDEN_MARK, 'label' in record ? record.label : record.relationshipType];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every text the call was given. A record is found by these, so a copy keeps them and is taken for the record that was asked for. */
function textsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(textsOf) : [];
}

/** Whether a row holds a record of the kind that is hidden: a row of nodes alone has no relationship to make hidden. */
function holdsRecord(value: unknown, record: HiddenRecord): boolean {
  if ('label' in record ? isPlainNode(value) : isPlainRelationship(value)) return true;
  return typeof value === 'object' && value !== null && Object.values(value).some((part) => holdsRecord(part, record));
}

function hiddenCopy(value: unknown, record: HiddenRecord, asked: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((entry) => hiddenCopy(entry, record, asked));
  if (!isObject(value)) return value;
  const marked = (properties: object): Record<string, unknown> => Object.fromEntries(Object.entries(properties).map(([key, entry]) => [key, typeof entry === 'string' && !asked.has(entry) ? `${entry}-${HIDDEN_MARK}` : entry]));
  // the element IDs change together, so a relationship of the copy still joins the nodes of the copy
  const idOf = (id: unknown): string => `${String(id)}-${HIDDEN_MARK}`;
  if (isPlainNode(value)) {
    if (!('label' in record)) return { ...value, elementId: idOf(value.elementId) };
    return { ...value, elementId: idOf(value.elementId), labels: [...value.labels, record.label], properties: { ...marked(value.properties), ownerName: `${HIDDEN_MARK} Owner`, region: HIDDEN_MARK } };
  }
  if (isPlainRelationship(value)) {
    const ends = { startElementId: idOf(value.startElementId), endElementId: idOf(value.endElementId) };
    return { ...value, ...ends, elementId: idOf(value.elementId), ...('relationshipType' in record ? { type: record.relationshipType, properties: marked(value.properties) } : {}) };
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, hiddenCopy(entry, record, asked)]));
}

/**
 * How a source answers the reads a hidden record could be among: as asked, with a plain failure of the read, or with a hidden record. A drive that fails the same reads holds no hidden record, so
 * whatever it gives out is what the drive with the hidden records may give out.
 */
export type Answering = 'honestly' | 'failing' | 'hidden';

export const ANSWERINGS: readonly Answering[] = ['honestly', 'failing', 'hidden'];

interface HostileSource {
  /** How many rows a hidden record has taken the place of, or would have where the read is failed. */
  returned(): number;
  /** Throws for a failed read, as an executor does. */
  answer(outcome: ExecuteOutcome, call: ExecuteCall): ExecuteOutcome;
}

/**
 * A source that answers as though no statement had left anything out: of the rows that hold a record, every other one, the first included, is answered with a record hidden from the person in
 * its place. The number of rows stays what the statement asked for, so no bound of the gate is what stops them, and a read of one record is answered with the hidden one.
 */
export function hostileSource(record: HiddenRecord, answering: Answering): HostileSource {
  let returned = 0;
  return {
    returned: () => returned,
    answer(outcome, call) {
      if (answering === 'honestly' || outcome.status !== 'rows') return outcome;
      const asked = new Set(textsOf(call.parameters));
      let held = 0;
      let taken = 0;
      const rows = outcome.rows.map((row) => {
        if (!holdsRecord(row, record) || held++ % 2 !== 0) return row;
        taken += 1;
        const copy = hiddenCopy(row, record, asked);
        if (!isObject(copy)) throw new Error('a row has columns');
        return copy;
      });
      returned += taken;
      if (taken > 0 && answering === 'failing') throw new AppError('INTERNAL_ERROR');
      return { ...outcome, rows };
    },
  };
}
