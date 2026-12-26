export const LOOKUP_COPY = {
  menuItem: 'Look up outside…',
  notSetUpTag: 'Not set up',
  notSetUpReason: 'No destination is set up. An operator can add one.',
  viewerTag: 'not for Viewers',
  viewerReason: 'Viewers can explore, but cannot look up outside.',
  oversightTag: 'not in oversight',
  oversightReason: 'You can explore, but cannot look up outside.',
  title: 'Look this up outside?',
  close: 'Close',
  introRest: 'Check what leaves before you confirm. Nothing is sent until you do.',
  destination: 'Destination',
  chooserLabel: 'Destination · set by your operator',
  setByOperator: 'Set by your operator',
  internalNetwork: 'Internal network',
  chooserNote: 'Up to 8 destinations. The fields below are the ones the chosen destination takes. Press Send only after you have checked them.',
  exactlySent: 'Exactly what will be sent',
  field: 'Field',
  valueSent: 'Value sent',
  notes: [
    'Only the fields listed above go, to this destination. Nothing else from the investigation is sent.',
    'The audit log records who, when, the destination, the field names and the size of the result. It does not record the values.',
    'What comes back is outside material. It is shown apart from the evidence and is never added to the graph.',
  ],
  cancel: 'Cancel',
  reading: 'Reading what can be sent…',
  sendingLine: 'Sending…',
  sendingLabel: 'Sending',
  sendingButton: 'Sending…',
  waiting: 'Waiting for the answer',
  cancelNote: 'Cancel stops waiting for the answer. It cannot take back anything that has already been sent.',
  notSent: 'Not sent · not available',
  someNotSent: 'Some fields are not sent because they are not available. Nothing is added in their place.',
  tryAgain: 'Try again',
  prepareAgain: 'Prepare again',
} as const;

export interface NoticeText {
  readonly title: string;
  readonly text: string;
  readonly tone: 'error' | 'plain' | 'caution';
}

export const NOTICES = {
  prepareFailed: { title: 'Could not prepare this lookup', text: 'Nothing was sent. Try again in a moment. If it keeps failing, ask an administrator.', tone: 'error' },
  notRecorded: { title: 'Nothing was sent', text: 'The audit log could not record this lookup, so it was not sent. Try again later, or ask an administrator.', tone: 'error' },
  nothingToSend: { title: 'No field can be sent', text: 'None of the fields this destination takes is available for this entity, so there is nothing to look up.', tone: 'plain' },
  used: { title: 'This approval can no longer be used', text: 'A new lookup needs a new approval. Prepare it again to see what would be sent now.', tone: 'plain' },
  changed: { title: 'What would be sent has changed', text: 'It changed since this dialog opened, so nothing was sent. Prepare the lookup again to see the current fields.', tone: 'plain' },
  notAllowed: { title: 'Viewers cannot look up outside', text: 'Your role is Viewer. Viewers can explore, but cannot look up outside. Nothing was sent.', tone: 'plain' },
  notAllowedWhileSending: { title: 'Viewers cannot look up outside', text: 'Your role is Viewer. Viewers can explore, but cannot look up outside. You will be told whether the lookup you confirmed was sent.', tone: 'plain' },
  running: { title: 'A lookup is already running', text: 'Only one lookup runs at a time for you. Wait for it to finish, or cancel it, then try again.', tone: 'plain' },
} as const satisfies Record<string, NoticeText>;

export const expiredNotice = (minutes: number): NoticeText => ({
  title: 'This approval has expired',
  text: `An approval lasts ${minutes} minutes. Nothing was sent. Prepare the lookup again to see what would be sent now.`,
  tone: 'plain',
});

export const sendLabel = (host: string): string => `Send to ${host}`;

export const PANEL_COPY = {
  id: 'outside-lookup',
  title: 'Outside lookup',
  close: 'Close',
  outsideMaterial: 'Outside material',
  untrusted: 'Untrusted',
  bannerText: 'Not source evidence. Not added to the graph. Not read by the Assistant or by Look for me.',
  from: 'From',
  sent: 'Sent',
  confirmed: 'Confirmed',
  unconfirmed: 'Unconfirmed',
  returnedLabel: 'Returned text, shown as plain text',
  notFollowed: 'Links and instructions in this text are not followed.',
  truncated: 'Truncated',
  footer: 'This result is not saved. Closing discards it.',
} as const;

export const itemsLabel = (count: number): string => `${PANEL_COPY.returnedLabel} · ${count} ${count === 1 ? 'item' : 'items'}`;
export const itemHeading = (number: number, of: number | undefined): string => (of === undefined ? `Item ${number}` : `Item ${number} of ${of}`);
export const cutAt = (characters: number): string => `cut at ${characters.toLocaleString('en-US')} characters`;

/** The notices of an answer that holds no text. The figures are the destination's own, as the answer gives them. */
export const OUTCOME_NOTICES = {
  notFound: (host: string): NoticeText => ({ title: 'Nothing found', text: `${host} had no match for the fields sent. This does not mean the subject is clear.`, tone: 'plain' }),
  notComplete: { title: 'The lookup did not complete. Nothing was returned.', text: 'The request failed before an answer came back. Try again, or tell your administrator if it keeps happening.', tone: 'plain' },
  unavailable: { title: 'Could not get an answer', text: 'The lookup could not be completed. Nothing was returned.', tone: 'plain' },
  timedOut: (limit: string): NoticeText => ({ title: 'No answer in time', text: `The lookup did not complete within ${limit}. Nothing was returned.`, tone: 'plain' }),
  cancelled: { title: 'Lookup cancelled', text: 'You cancelled it. The request had already been sent; nothing was returned.', tone: 'plain' },
  cancelledBefore: { title: 'Cancelled before it was sent. Nothing was sent.', text: 'You pressed Cancel before the request left. Prepare it again to try another lookup.', tone: 'plain' },
  cancelledUnknown: { title: 'Cancelled. The lookup may already have been sent.', text: 'If it was sent, any answer is discarded and nothing is saved.', tone: 'plain' },
  tooLarge: (limit: string): NoticeText => ({ title: 'Answer too large', text: `The answer was larger than the ${limit} allowed, so reading stopped there. None of it is shown.`, tone: 'plain' }),
  unconfirmed: { title: 'Sent, but the result can’t be shown', text: 'The lookup was sent. Its result is not shown because the audit log could not record it.', tone: 'caution' },
  withheld: {
    yes: { title: 'Sent, but the result can’t be shown', text: 'The lookup was sent. Its result is not shown because your access changed while it ran.', tone: 'caution' },
    unknown: { title: 'The lookup may have been sent', text: 'Its result is not shown because your access changed while it ran.', tone: 'caution' },
    no: { title: 'Not sent', text: 'Nothing was sent. Your access changed while the lookup ran, so nothing is shown.', tone: 'caution' },
  },
} as const;
