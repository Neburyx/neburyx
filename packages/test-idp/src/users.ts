export interface TestUser {
  readonly subject: string;
  readonly name: string;
  readonly email: string;
  readonly groups: readonly string[];
  /** Claims beside, or in place of, those above, for a test that needs a token of an odd shape; `undefined` leaves a claim out. */
  readonly claims?: Readonly<Record<string, unknown>>;
}

export const TEST_GROUPS = { administrator: 'neburyx-administrators', investigator: 'neburyx-investigators', viewer: 'neburyx-viewers' } as const;

const person = (subject: string, name: string, groups: readonly string[]): TestUser => ({ subject, name, email: `${subject}@example.test`, groups });

export const TEST_USERS: readonly TestUser[] = [
  person('alex.admin', 'Alex Admin', [TEST_GROUPS.administrator]),
  person('ines.investigator', 'Ines Investigator', [TEST_GROUPS.investigator]),
  person('vik.viewer', 'Vik Viewer', [TEST_GROUPS.viewer]),
  person('sam.several', 'Sam Several', [TEST_GROUPS.viewer, TEST_GROUPS.investigator]),
  person('nora.nogroup', 'Nora Nogroup', []),
];
