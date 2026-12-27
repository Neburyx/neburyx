import type { ExportFormat } from '@neburyx/contracts';
import { CLEARED_LINE } from '../access/copy.js';
import type { OutOfDate } from '../access/held-made.js';

export const EXPORT_BUTTON = 'Export';
export const EXPORT_TITLE = 'Export current view';
export const FORMAT_LABEL = 'Format';
export type PictureFormat = ExportFormat | 'png';
export const FORMAT_NAMES: Readonly<Record<PictureFormat, string>> = { json: 'JSON', csv: 'CSV', png: 'PNG' };
export const PREVIEW_HEADING = 'Every export starts with';
export const FILE_MASKED_LINE = 'masking: on · the header states how many fields are masked';
export const PICTURE_MASKED_LINE = 'masking: on · the picture states how many fields are masked';
export const FOOTNOTE = 'Exports are partial views, not signed evidence.';
export const CANCEL = 'Cancel';
export const TRY_AGAIN = 'Try again';
export const PREPARING = 'Preparing…';
export const DONE_ANNOUNCEMENT = 'Export downloaded.';
export const PACK_FORMAT = 'Evidence pack';
export const PACK_PREVIEW_HEADING = 'Every evidence pack starts with';
export const PACK_CAPTURED_LINE = 'captured: when you create it, read again through your access';
export const PACK_SIGNATURE_LINE = 'signature: Ed25519';
export const PACK_FOOTNOTE = 'A pack is a signed, point-in-time record. It is not a legal archive.';
export const PACK_MASK_OFF_STATE = 'Off · the pack holds all values you may see';
/** While a reveal is on, the file holds the values a policy masks, so neither hint says they stay masked. */
export const packMaskHint = (revealed: boolean): string => `Hides fields marked pii in neburyx.yaml.${revealed ? '' : ' Fields your policy masks stay masked.'} A pack also lists what it could not capture, with the reason.`;
export const CREATE_PACK = 'Create evidence pack';
export const CREATING = 'Creating…';
export const CLOSE = 'Close';
export const PACK_CREATING = 'Creating the evidence pack…';
export const PACK_CREATING_TEXT = 'Reading the view again, then building and signing the pack. This can take a few seconds. Keep this window open.';
export const PACK_CREATED = 'Evidence pack created.';
export const PACK_FAILED = 'The evidence pack could not be made.';
export const PACK_TOO_LARGE = 'This view is too large for an evidence pack.';
export const PACK_STORE_UNAVAILABLE = 'The place where packs are kept is not available, so nothing was kept. Try again, or ask the person who runs this installation.';
export const PACK_NOT_RECORDED = 'The evidence pack was not made because it could not be recorded.';
export const PACK_NOT_RECORDED_TEXT = 'Nothing was kept. Try again.';
export const PACK_ROW_LABELS = { entities: 'Entities', relationships: 'Relationships', aggregates: 'Aggregate relationships' } as const;
export const packTooLargeText = (limits: ExportLimits): string =>
  `A pack holds at most ${count(limits.maxEntities)} entities, ${count(limits.maxRelationships)} relationships and ${count(limits.maxAggregates)} aggregate relationships. Nothing was made. Make the view smaller, then try again.`;
export const packRowText = (value: number, limit: number): string => `${count(value)} · exact · limit ${count(limit)}${value > limit ? ' · over' : ''}`;
export const TRY_AGAIN_SENTENCE = `${TRY_AGAIN}.`;
export const PICTURE_FAILURE = 'The export could not be made. Try again.';
export const NETWORK_FAILURE = 'The export could not be made. Try again.';
export const SCHEMA_FAILURE = 'The answer could not be read. Try again.';
export const EXPORT_BUSY = 'This export is already being made. Try again in a moment.';
export const EXPORT_DISABLED_SOURCE = 'Not available while the source has changed.';
export const EXPORT_ROLE_LOCKED = 'Your role cannot export.';
export const EXPORT_VIEWERS_LOCKED = 'Viewers can explore, but cannot export.';

export const INCLUDE_SUMMARY = 'Include AI case summary';
export const SUMMARY_NO_DRAFT = 'Draft a summary first';
export const SUMMARY_EXPIRED = 'The draft has expired';
export const SUMMARY_EDITED = "Edited text can't be exported with the summary";
export const SUMMARY_NOT_FOR_PICTURE = 'Not for a picture';
export const SUMMARY_REFUSED = 'The summary could not be included, so nothing was exported. You can export without it.';

export const downloadLabel = (format: PictureFormat, masked = false): string => `Download ${FORMAT_NAMES[format]}${masked ? ' (masked)' : ''}`;

export const MASK_BUTTON = 'Mask critical fields';
export const maskHint = (names: readonly string[] | undefined, revealed: boolean): string => `Hides fields marked pii in neburyx.yaml${names === undefined || names.length === 0 ? '' : ` (${names.join(', ')})`}.${revealed ? '' : ' Fields your policy masks stay masked.'}`;
export const MASK_OFF_STATE = 'Off · exports include all values';
export const MASK_LOCKED_BY_SWITCH = 'Locked on while the view is masked';
export const MASK_LOCKED_BY_POLICY = "Your organization’s policy masks these fields in every export. You cannot turn this off.";
export const maskPolicyState = (fields: number | undefined): string => (fields === undefined ? 'On · Locked by policy' : `On · Locked by policy · ${fields} ${fields === 1 ? 'field' : 'fields'} masked in the file`);
export const policyMaskedLine = (fields: number): string => `masking: ${fields} critical fields masked`;
export const maskOnState = (fields: number | undefined): string => (fields === undefined ? 'On' : `On · ${fields} ${fields === 1 ? 'field' : 'fields'} marked pii in this view`);

export interface ExportLimits {
  readonly maxEntities: number;
  readonly maxRelationships: number;
  readonly maxAggregates: number;
}

const count = (value: number): string => value.toLocaleString('en-US');

/** The server's sentence for an export that is too large does not carry the numbers; the dialog adds them. */
export const tooLargeText = (message: string, limits: ExportLimits): string =>
  `${message} An export holds at most ${count(limits.maxEntities)} entities, ${count(limits.maxRelationships)} stored relationships and ${count(limits.maxAggregates)} aggregated or derived relationships.`;

export const REFUSED_BANNER_ID = 'export-download-refused';
export const REFUSED_CHIP = 'Export';
export const REFUSED_HEADLINE = 'Your access changed since this export was made.';
export const REFUSED_TEXT = 'Export again to get a file that matches your current access.';
export const SOURCE_REFUSED_HEADLINE = 'The source of this export changed since it was made.';
export const SOURCE_REFUSED_TEXT = 'The file is no longer available.';
const FILE_UNCHECKED_LINE = 'This file could not be checked, so it is not saved.';

export type Unsaved = 'file' | 'pack';
const NOT_SAVED_LINES: Readonly<Record<Unsaved, string>> = { file: 'Your access changed, so the file was not saved.', pack: 'Your access changed, so the pack was not saved.' };

/**
 * A file dropped for a change of access, one dropped because its source is another, and one whose access cannot be checked. `unsaved` is what a press asked to save and did not get: nothing prepared was on the screen to be
 * cleared, or the press is what the person is waiting on.
 */
export const clearedFileLine = (why: OutOfDate, unsaved?: Unsaved): string =>
  why === 'repointed' ? `${SOURCE_REFUSED_HEADLINE} ${SOURCE_REFUSED_TEXT}` : why === 'changed' ? (unsaved === undefined ? CLEARED_LINE : NOT_SAVED_LINES[unsaved]) : FILE_UNCHECKED_LINE;
export const EXPORT_AGAIN = 'Export again';

export const PACK_OPEN = 'Open in Evidence packs';
export const PACK_DOWNLOAD = 'Download pack';
export const PACK_DOWNLOAD_BUSY = 'Preparing…';
export const PACK_UNAVAILABLE_KEY = 'Evidence packs are not available: no signing key is set up.';
type Quantity = { readonly value: number; readonly one: string; readonly many: string };
const quantity = ({ value, one, many }: Quantity): string => `${value} ${value === 1 ? one : many}`;
/** What a stored pack holds, from its summary: the counts are read from the pack's own files, so they are exact; the absent items carry the fixed count words when their total is not exact, and none when a count has no number. */
export function packFiguresLine(held: { readonly entities: number; readonly relationships: number }, absent: readonly { readonly value?: number | undefined; readonly quality: string }[], nothingAbsent: string, absentIntro: string): string {
  const holds = `It holds ${quantity({ value: held.entities, one: 'entity', many: 'entities' })} and ${quantity({ value: held.relationships, one: 'relationship', many: 'relationships' })}, both exact.`;
  if (absent.length === 0) return `${holds} ${nothingAbsent}`;
  const known = absent.every((count) => count.value !== undefined);
  if (!known) return `${holds} ${absentIntro}`;
  const total = absent.reduce((sum, count) => sum + (count.value ?? 0), 0);
  // a total is exact only when every part is; else it takes the weakest word of its parts, and a lower bound stays a lower bound
  const quality = absent.some((count) => count.quality === 'lowerBound') ? 'lowerBound' : absent.some((count) => count.quality !== 'exact') ? 'estimated' : 'exact';
  if (quality === 'exact') return `${holds} ${total === 1 ? '1 item is absent, with its reason.' : `${total} items are absent, each with its reason.`}`;
  const words = quality === 'estimated' ? `~ ${total} (estimated)` : `≥ ${total} · lower bound`;
  return `${holds} ${words} items are absent, each with its reason.`;
}
/** The signature line of the preview with the first characters of the key's public id, as the pack detail of the tab shows it. */
export const packSignatureLine = (keyId: string): string => `${PACK_SIGNATURE_LINE} · key ${keyId.slice(0, 6)}`;
