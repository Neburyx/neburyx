import type { LookupResult } from '@neburyx-kit/contracts';
import { LOOKUP_MAX_STRING_CHARACTERS, type LookupSendResponse } from '@neburyx/contracts';

const MAX_STRING_CHARACTERS = LOOKUP_MAX_STRING_CHARACTERS;
const MAX_DEPTH = 6;
/** C0 and C1 controls, the line and paragraph separators and the characters that change the direction of text, which a destination could use to make one value read as another. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;

type Item = Extract<NonNullable<LookupSendResponse['items']>[number], { origin: 'external' }>;

interface Shown {
  readonly text: string;
  readonly cut: boolean;
}

function plain(value: string): Shown {
  const clean = value.replace(CONTROL, '');
  const characters = Array.from(clean);
  return characters.length > MAX_STRING_CHARACTERS ? { text: characters.slice(0, MAX_STRING_CHARACTERS).join(''), cut: true } : { text: clean, cut: false };
}

function scalar(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** One item's structured data as plain lines: a key and its value, nested values indented, a list as numbered lines. Nothing is rendered as markup and no link is made. */
function linesOf(data: Readonly<Record<string, unknown>>): { readonly lines: Item['lines']; readonly rows: Item['rows']; readonly truncated: string[] } {
  const rows: Item['rows'] = [];
  const truncated: string[] = [];
  const put = (indent: number, label: string, text: string, owner: string): void => {
    const shown = plain(text);
    const name = plain(label);
    // an entry of a list has no key of its own: a cut one is named by the key that holds the list
    if (shown.cut) truncated.push(name.text === '' ? plain(owner).text : name.text);
    rows.push({ indent, label: name.text, value: shown.text });
  };
  const walk = (value: unknown, indent: number, label: string, owner: string): void => {
    if (typeof value === 'object' && value !== null) {
      if (indent >= MAX_DEPTH) {
        put(indent, label, '(more values are not shown)', owner);
        return;
      }
      if (label !== '') rows.push({ indent, label: plain(label).text, value: '' });
      if (Array.isArray(value)) value.forEach((entry: unknown) => walk(entry, indent + 1, '', label === '' ? owner : label));
      else for (const [key, entry] of Object.entries(value)) walk(entry, indent + 1, key, key);
      return;
    }
    put(indent, label, scalar(value), owner);
  };
  for (const [key, value] of Object.entries(data)) walk(value, 0, key, key);
  // the deprecated flat lines are the sanitized rows joined, so the two always agree
  const lines: Item['lines'] = rows.map((row) => ({ indent: row.indent, text: row.label === '' ? row.value : row.value === '' ? `${row.label}:` : `${row.label}: ${row.value}` }));
  return { lines, rows, truncated };
}

/** Every item of a found result, numbered, as plain text and marked as outside material: no evidence reference, no graph identifier, no markup, no link. */
export function shownItems(result: Extract<LookupResult, { status: 'found' }>): NonNullable<LookupSendResponse['items']> {
  return result.items.map((item, index) => {
    const { lines, rows, truncated } = linesOf(item.data);
    return { number: index + 1, of: result.items.length, origin: 'external' as const, provenance: { provider: item.provenance.provider, retrievedAt: item.provenance.retrievedAt }, lines, rows, truncated };
  });
}
