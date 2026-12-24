export const OPENING = 'Opening the investigation…';
export const openingOver = (previousTitle: string): string => `${OPENING} The graph shown is still “${previousTitle}”.`;
export const RESUMED = 'An existing investigation for this case reference was opened.';
export const NOT_FOUND_TITLE = 'Investigation not found';
export const NOT_FOUND_TEXT = 'There is no investigation at this link among yours.';
export const BACK_TO_HOME = 'Back to Home';
export const TRY_AGAIN = 'Try again';
export const couldNotOpenIn = (sourceName: string): string => `Could not open in ${sourceName}.`;
export const OPENING_LINK = 'Opening the link…';
export const OPENING_LINK_TITLE = 'Opening a link';
export const OPENING_LINK_TEXT = 'Opens the entity that the link names, in its source.';
export const LINK_MALFORMED_TITLE = 'This link is not a valid Neburyx link';
export const LINK_MALFORMED_TEXT = 'A link names a source, an entity type and an ID, and at most a case reference.';
export const LINK_NOT_FOUND_TITLE = 'Nothing was found at this link';
export const LINK_NOT_FOUND_TEXT = 'No entity was found at this link among the sources you can read.';
export const LINK_UNKNOWN_TYPE_TITLE = 'This source has no such entity type';
export const linkUnknownTypeText = (sourceName: string): string => `${sourceName} has no entity type of the name this link gives.`;
export const LINK_FAILED_TITLE = 'The link could not be opened';
export const LINK_GO_HOME = 'Go to Neburyx';
export const DEMO_OPENING = 'Opening the demo case…';
export const DEMO_OPEN_FAILED = 'The demo case could not be opened.';
export const LINK_REFUSED = {
  expired: { title: 'This link has expired', text: 'Links to an investigation stop working after a time. Ask the person who sent it for a new link, or open the investigation from your list.' },
  'not-valid': { title: 'This link is not valid', text: 'It may have been changed or copied only in part. Ask the person who sent it for the link again, or open the investigation from your list.' },
} as const;
export const PROMPT_OPEN = 'Open';
export const PROMPT_NOT_OF_THIS_APP = 'That is not a link of this app: paste a link or a path that starts with a slash.';
export const PROMPT_NOT_A_LINK = 'That is not a valid link: it names a source, an entity type and an ID, and at most a case reference.';
export const PROMPT_GIVE_SOURCE = 'Give the source.';
export const PROMPT_GIVE_ENTITY_TYPE = 'Give the entity type.';
export const PROMPT_GIVE_STABLE_ID = 'Give the stable ID.';
export const PROMPT_MASKED_VALUE = 'Masking is on. A personal-data ID can be opened by its value only when masking is off; turn masking off, or open it from the graph.';
export const PROMPT_NOT_FOUND = 'That entity is not in the source.';
export const PROMPT_SOURCE_SHAPE = 'The source ID starts with a letter or a digit and has only letters, digits, dots, dashes and underscores.';
export const promptTooLong = (what: string, limit: number): string => `The ${what} is longer than ${limit} characters.`;
export const PROMPT_LABELS = { form: 'Open a link', partsForm: 'Open by parts', link: 'Link', source: 'Source', entityType: 'Entity type', stableId: 'Stable ID', caseRef: 'Case reference (optional)' } as const;
export const REFUSED_SOURCE_TITLE = 'This source is no longer granted to you';
export const refusedSourceText = (title: string, caseRef: string | null, sourceName: string): string =>
  `The investigation ${title}${caseRef === null ? '' : ` (${caseRef})`} is on ${sourceName}, whose grant was removed. It cannot be opened, even read-only. Grant the source again (the deployment guide shows how) to open it.`;
export const BACK_TO_OVERSIGHT = 'Back to oversight';
