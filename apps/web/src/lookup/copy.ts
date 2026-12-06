/** The words of the outside lookup screens, as the frames draw them. */
export const LOOKUP_COPY = {
  menuItem: 'Look up outside…',
  notSetUpTag: 'Not set up',
  notSetUpReason: 'No destination is set up. An operator can add one.',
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
    'Only these fields go, to this destination. No account numbers, no relationships and no other investigation details.',
    'The audit log records who, when, the destination, the field names and the size of the result. It does not record the values.',
    'What comes back is outside material. It is shown apart from the evidence and is never added to the graph.',
  ],
  cancel: 'Cancel',
  reading: 'Reading what can be sent…',
  sentLine: 'The lookup has been sent.',
  sentLabel: 'Sent',
  sendingButton: 'Sending…',
  waiting: 'Waiting for the answer',
  cancelNote: 'Cancel stops waiting for the answer. It cannot take back what has already been sent.',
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

/** The notices of the dialog's states, as the frames word them. */
export const NOTICES = {
  prepareFailed: { title: 'Could not prepare this lookup', text: 'Nothing was sent. Try again in a moment. If it keeps failing, ask an administrator.', tone: 'error' },
  notRecorded: { title: 'Nothing was sent', text: 'The audit log could not record this lookup, so it was not sent. Try again later, or ask an administrator.', tone: 'error' },
  nothingToSend: { title: 'No field can be sent', text: 'None of the fields this destination takes is available for this entity, so there is nothing to look up.', tone: 'plain' },
  used: { title: 'This approval was already used', text: 'This lookup was already sent. A new lookup needs a new approval. Prepare it again to see what would be sent now.', tone: 'plain' },
  changed: { title: 'What would be sent has changed', text: 'It changed since this dialog opened, so nothing was sent. Prepare the lookup again to see the current fields.', tone: 'plain' },
  running: { title: 'A lookup is already running', text: 'Only one lookup runs at a time for you. Wait for it to finish, or cancel it, then try again.', tone: 'plain' },
} as const satisfies Record<string, NoticeText>;

export const expiredNotice = (minutes: number): NoticeText => ({
  title: 'This approval has expired',
  text: `An approval lasts ${minutes} minutes. Nothing was sent. Prepare the lookup again to see what would be sent now.`,
  tone: 'plain',
});

export const sendLabel = (host: string): string => `Send to ${host}`;

/** The words of the panel that shows what a lookup returned, or why nothing came back. */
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
export const itemHeading = (number: number, of: number): string => `Item ${number} of ${of}`;
export const cutAt = (characters: number): string => `cut at ${characters.toLocaleString('en-US')} characters`;

/** The notices of an answer that holds no text. The figures are the destination's own, as the answer gives them. */
export const OUTCOME_NOTICES = {
  notFound: (host: string): NoticeText => ({ title: 'Nothing found', text: `${host} had no match for the fields sent. This does not mean the subject is clear.`, tone: 'plain' }),
  notComplete: { title: 'The lookup did not complete. Nothing was returned.', text: 'The request failed before an answer came back. Try again, or tell your administrator if it keeps happening.', tone: 'plain' },
  unavailable: { title: 'Could not get an answer', text: 'The destination was unavailable. Nothing was returned.', tone: 'plain' },
  timedOut: (seconds: number): NoticeText => ({ title: 'No answer in time', text: `The destination did not answer within ${seconds} seconds. Nothing was returned.`, tone: 'plain' }),
  cancelled: { title: 'Lookup cancelled', text: 'You cancelled it. The request had already been sent; nothing was returned.', tone: 'plain' },
  tooLarge: (kib: number): NoticeText => ({ title: 'Answer too large', text: `The answer was larger than the ${kib} KiB allowed, so it was not read. Nothing was returned.`, tone: 'plain' }),
  unconfirmed: { title: 'Sent, but the result can’t be shown', text: 'The lookup was sent. Its result is not shown because the audit log could not record it. The record shows this lookup as unconfirmed.', tone: 'caution' },
} as const;
