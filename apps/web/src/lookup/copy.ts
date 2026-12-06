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
  readonly tone: 'error' | 'plain';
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
