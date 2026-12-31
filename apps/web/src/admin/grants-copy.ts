export const GRANTS_COPY = {
  loading: 'Loading source grants',
  noSources: 'No sources are configured.',
  storedSensitive: 'Stored sensitive grant',
  byRole: 'View sensitive properties: On · Administrator role',
  storedForAdministrator: 'A sensitive grant is stored. The Administrator role gives this already; the grant applies if the role becomes Investigator. It can be turned off.',
  viewer: 'Off · Restricted for Viewer role.',
  noRole: 'Off · no role',
  storedWithoutEffect: 'A sensitive grant is stored. It has no effect while the role is this one and would apply after a role change. It can be turned off, not on.',
  disabled: 'This account is disabled. Access can be removed, not added or changed.',
  keptElsewhere: 'Some grants are on sources that are no longer configured. They are kept, not editable here.',
  preview: 'Restricted viewer preview',
  masked: 'Masked values only. Source data is unchanged.',
  madeUp: 'The two values are made up.',
  versioned: 'Changes to roles and grants are versioned and audited. A change applies from the person’s next request.',
  save: 'Save changes',
  saving: 'Saving',
  cancel: 'Cancel',
  reload: 'Reload grants',
  changedText: 'Someone else changed these grants since you opened them. Reload to see their version; your changes are kept.',
  conflict: 'This could not be saved. Nothing was changed. Reload to see what is stored now.',
  notSaved: 'Nothing was saved.',
  saved: 'Saved. The change applies from the person’s next request.',
  unknown: 'Whether the change was stored is not known here. These are the grants as stored now.',
  'access-changed': 'Your own access changed while saving. These are the grants as stored now.',
} as const;

/** What a refused save says, by its reason. */
export const SAVE_REFUSALS: ReadonlyMap<string, string> = new Map([
  ['source-not-configured', 'A source in your changes is no longer configured. Nothing was saved. Reload to see what is stored now.'],
  ['person-disabled', 'This account is disabled, so access can only be removed. Nothing was saved. Reload to see what is stored now.'],
  ['sensitive-not-allowed', 'The person’s role does not allow a sensitive grant to be turned on. Nothing was saved. Reload to see what is stored now.'],
  ['not-editable', 'This account is not editable. Nothing was saved.'],
]);
