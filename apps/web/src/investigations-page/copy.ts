export const PAGE_TITLE = 'Investigations';
export const PAGE_DESCRIPTION = 'Find, open and manage your investigations and saved views.';

export const TABS_LABEL = 'Investigations and saved views';
export const TAB_INVESTIGATIONS = 'Investigations';
export const TAB_SAVED_VIEWS = 'Saved views';
export const TAB_EVIDENCE_PACKS = 'Evidence packs';
export const tabWithCount = (label: string, count: number | undefined): string => (count === undefined ? label : `${label} (${count})`);

export const COLUMN_TITLE = 'Title and referral';
export const COLUMN_ENTITY = 'Starting entity';
export const COLUMN_SOURCE = 'Source';
export const COLUMN_EDITED = 'Last edited (UTC)';
export const COLUMN_OWNER = 'Owner';
export const COLUMN_COUNTS = 'Entities / relationships';
export const COLUMN_COUNTS_LOADED = ' (loaded)';
export const COLUMN_ACTIONS = 'Actions';
export const TABLE_CAPTION = 'Your investigations, most recently edited first';
export const COUNTS_NOT_AVAILABLE = 'Counts not available';

export const LOADING = 'Loading investigations…';
export const EMPTY = 'No investigations yet. Open one from Home.';
export const GO_HOME = 'Go to Home';
export const NOTHING_YET_TITLE = 'No investigations yet';
export const NOTHING_YET_START = 'Start one from Home: search for an entity or open a pattern.';
export const NOTHING_YET_VIEWER = 'Viewers can explore, but cannot start an investigation.';
export const NOT_GRANTED_TITLE = 'No source is granted to you';
export const NOT_GRANTED_ADMINISTRATOR = 'An investigation opens on a granted source. Grant a source (the deployment guide shows how), then start one from Home.';
export const NOT_GRANTED_OTHERS = 'An investigation opens on a granted source. Ask an administrator for access.';
export const NO_MATCH = 'No investigations match these filters.';
export const CLEAR_FILTERS = 'Clear filters';
export const COULD_NOT_READ = 'The investigations could not be read.';
export const TRY_AGAIN = 'Try again';
export const SHOW_MORE = 'Show more';
export const LOADING_MORE = 'Loading…';
export const MORE_FAILED = 'The next investigations could not be read.';
export const MORE_VIEWS_FAILED = 'The next views could not be read.';
export const showing = (shown: number, matching: number): string => `Showing ${shown} of ${matching}`;

export const FILTERS_LABEL = 'Filter investigations';
export const STATUS_LABEL = 'Status';
export const SOURCE_LABEL = 'Source';
export const ALL_SOURCES = 'All sources';
export const TEXT_LABEL = 'Title or referral';
export const TEXT_PLACEHOLDER = 'Search title or referral';
export const TEXT_TOO_SHORT = 'Type at least 2 characters.';
export const ARCHIVED_HIDDEN = 'Archived investigations are hidden.';
export const SIGNED_IN_OPEN_NOTE = 'Archived are hidden. Counts are shown only on investigations you created.';
export const STATUS_OPTIONS = [
  { value: 'open', label: 'Open' },
  { value: 'closed', label: 'Closed' },
  { value: 'archived', label: 'Archived' },
] as const;

export const ROW_MENU_BUTTON = (title: string): string => `Actions for ${title}`;
export const ROW_MENU_LABEL = (title: string): string => `Actions for ${title}`;
export const OPEN = 'Open';
export const rowLeft = (title: string, status: 'open' | 'closed' | 'archived'): string => `“${title}” is ${status === 'open' ? 'reopened' : status}. It is no longer in this list.`;

export const SAVED_VIEWS_LABEL = 'Your saved views, newest first';
export const VIEW_NAME = 'View name';
export const VIEW_INVESTIGATION = 'Investigation';
export const VIEW_SAVED_BY = 'Saved by';
export const VIEW_SAVED_AT = 'Saved at (UTC)';
export const NO_VIEWS = 'No named views yet. Save one from an investigation.';
export const VIEWS_FOOTNOTE = 'A named view is a saved copy of exploration state. It never changes; restoring one copies it into your own draft. An evidence pack is a signed, point-in-time record.';
export const openView = (view: string, investigation: string): string => `Open “${view}” in ${investigation}`;
export const viewNotLoaded = (status: 'closed' | 'archived'): string => `This investigation is ${status}. The view was not loaded. Reopen it to restore a view.`;
export const COULD_NOT_READ_VIEWS = 'The saved views could not be read.';

export const EVIDENCE_TAB_WHY = 'Packs cannot be used on this installation yet';
export const EVIDENCE_UNAVAILABLE_TAB = 'Evidence packs · not available';
export const EVIDENCE_PACKS_LABEL = 'Your evidence packs, newest first';
export const EVIDENCE_COLUMN_CREATED = 'Created (UTC)';
export const EVIDENCE_COLUMN_CREATED_BY = 'Created by';
export const EVIDENCE_COLUMN_SIZE = 'Size';
export const EVIDENCE_COLUMN_SIGNATURE = 'Signature';
export const EVIDENCE_COLUMN_RETENTION = 'Retention';
export const EVIDENCE_SIGNED = 'Signed';
export const EVIDENCE_STORED_COPY_CHANGED = 'Stored copy changed';
export const EVIDENCE_DOWNLOAD = 'Download';
export const EVIDENCE_NOT_AVAILABLE_ACTION = 'Not available';
export const EVIDENCE_NO_EXPIRY = 'No expiry set';
export const evidenceRetentionUntil = (date: string): string => `Until ${date} UTC`;
export const evidenceDownloadLabel = (title: string): string => `Download the evidence pack of ${title}`;
export const evidenceOpenLabel = (title: string): string => `Open the evidence pack of ${title}`;
export const EVIDENCE_FOOTNOTE = 'An evidence pack is a signed, point-in-time record of a view. It is not a legal archive. Check one offline with neburyx verify-pack.';
export const EVIDENCE_EMPTY_TITLE = 'No evidence packs yet.';
export const EVIDENCE_EMPTY_BODY = 'An evidence pack is a signed record of a view: what it held, what it could not hold, and why. To make one, open an investigation, choose Export, then Evidence pack.';
export const COULD_NOT_READ_EVIDENCE = 'The evidence packs could not be read.';
export const MORE_EVIDENCE_FAILED = 'The next evidence packs could not be read.';
export const EVIDENCE_LOADING = 'Reading your evidence packs…';
export const EVIDENCE_UNAVAILABLE_TITLE = 'Evidence packs are not available';
export const EVIDENCE_ROLE_TITLE = 'Evidence packs are not available to your role';
export const EVIDENCE_ROLE_TEXT = 'Viewers cannot create or open evidence packs. An administrator can change your role.';
export const EVIDENCE_ROLE_UNAFFECTED = 'You can still explore investigations. Saving and exporting are not available to Viewers.';
export const EVIDENCE_ASK_ONE = 'Ask the person who runs this installation to set it up.';
export const EVIDENCE_ASK_BOTH = 'Ask the person who runs this installation to set them up.';
export const EVIDENCE_UNAFFECTED = 'Your investigations, saved views and exports are not affected.';
/** What is missing, by the reason the server gives; the build without the capability has its own sentence and no one to ask. */
export const EVIDENCE_REASON_SENTENCES: Readonly<Record<'not-configured' | 'key-not-configured' | 'store-not-configured' | 'not-in-this-edition', string>> = {
  'not-in-this-edition': 'Evidence packs are not part of this build of Neburyx.',
  'key-not-configured': 'No signing key is set up, so packs cannot be signed.',
  'store-not-configured': 'No place to keep packs is set up, so packs cannot be kept.',
  'not-configured': 'No signing key and no place to keep packs are set up, so packs cannot be made.',
};

export const OPEN_READ_ONLY = 'Open read-only';
export const OVERSIGHT_CHIP = 'Oversight (Administrator)';
export const OVERSIGHT_NOTE = 'Every investigation on your granted sources.';
export const OVERSIGHT_BANNER = "Oversight · read-only. No entity or relationship counts are shown. Opening another person's investigation is read-only and is recorded in the audit log.";
export const OVERSIGHT_EMPTY_TITLE = 'No investigation on your granted sources';
export const OVERSIGHT_EMPTY_TEXT = 'When someone opens an investigation on a source granted to you, it appears here for read-only oversight.';
export const DELETED_CHIP = 'Deleted';
export const retentionLine = (days: number): string => `Investigations you delete now stay restorable for ${days === 1 ? '1 day' : `${days} days`}.`;
export const DELETED_FOOTNOTE = 'Restoring puts an investigation back as it was, with its named views and notes. Views deleted earlier stay deleted.';
export const DELETED_TABLE_CAPTION = 'Your deleted investigations, most recently deleted first';
export const COLUMN_DELETED = 'Deleted (UTC)';
export const COLUMN_PURGES = 'Purges on (UTC)';
export const RESTORE = 'Restore';
export const restoreLabel = (title: string): string => `Restore ${title}`;
export const NO_DELETED = 'No deleted investigations.';
export const RESTORED = 'Investigation restored.';
export const CANNOT_RESTORE = 'This investigation can no longer be restored. The list is updated.';

export const VIEW_DELETE_ACTION = 'Delete';
export const deleteViewLabel = (view: string, investigation: string): string => `Delete “${view}” from ${investigation}`;
export const viewsReadOnlyReason = (status: 'closed' | 'archived'): string => `This investigation is ${status}. Reopen it to delete its views.`;

export const EVIDENCE_DRAWER_KIND = 'Evidence pack';
export const EVIDENCE_DRAWER_CLOSE = 'Close';
export const EVIDENCE_DRAWER_DOWNLOAD = 'Download pack';
export const EVIDENCE_DRAWER_LOADING = 'Reading the pack';
export const EVIDENCE_CAPTURED = 'Captured';
export const EVIDENCE_ABSENT = 'Absent';
export const EVIDENCE_ABSENT_INTRO = 'What the pack does not hold, each with its reason.';
export const EVIDENCE_NOTHING_ABSENT = 'Nothing is absent. Every element the view held was captured.';
export const EVIDENCE_AGGREGATES_NOTE = 'Aggregate relationships list no evidence by their nature.';
export const EVIDENCE_KEEPING = 'Keeping and checking';
export const EVIDENCE_HASH_LABEL = 'Pack hash';
export const EVIDENCE_VERIFY = 'Check this pack offline: neburyx verify-pack <file> --public-key <file>. A pack is a signed, point-in-time record. It is not a legal archive.';
export const EVIDENCE_CANNOT_DOWNLOAD = 'This pack cannot be downloaded.';
export const EVIDENCE_CANNOT_DOWNLOAD_WHY = 'The stored file no longer matches the hash recorded when the pack was made, so it is not served. The refusal is in the audit log. Make a new pack from the investigation.';
export const COULD_NOT_READ_PACK = 'The pack could not be read.';
export const COULD_NOT_DOWNLOAD_PACK = 'The pack could not be downloaded.';
export const evidenceCapturedLine = (masked: number): string => `Read again through your access when the pack was made, with ${masked} ${masked === 1 ? 'field' : 'fields'} masked.`;
export const evidenceValuesNotShown = (names: readonly string[]): string => `Evidence values not shown: ${names.join(', ')}.`;
export const evidenceCreatedLine = (ref: string | null, created: string, by: string): string => `${ref === null ? '' : `${ref} · `}created ${created} UTC by ${by}`;
export const evidenceSigningLine = (keyId: string, source: string, server: string): string => `Ed25519 · key ${keyId.slice(0, 6)} · ${source} · ${server}`;
export const EVIDENCE_ABSENT_CARDS = {
  'not-retrieved': { title: 'Elements not yet retrieved', reason: 'The view had not loaded them when the pack was made, so the pack does not hold them.' },
  'partial-read': { title: 'Reads cut short', reason: 'The view loaded only the first page of some relationships. The source was not asked for the rest.' },
  'evidence-unavailable': { title: 'Evidence for relationships', reason: 'The evidence for this item is not available.' },
  'view-image': { title: 'View image', reason: undefined },
} as const;
