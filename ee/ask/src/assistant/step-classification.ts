import { ASSISTANT_STEP_PHASES } from '@neburyx/contracts';

type Phase = (typeof ASSISTANT_STEP_PHASES)[number];

/**
 * The reviewed classification of the step parts of a streamed turn, by the phases of the step schema: a `bookkeeping` part names only its number and its phase (no tool, label, subject, kind or read) and is emitted while the durable writer is down;
 * a `delivery` part names a read (its tool, label and subject) or carries a finished read's record, and is emitted only after its own event is stored. A phase added to the schema without a row here does not compile.
 */
export const STEP_PART_CLASS = {
  routing: 'bookkeeping',
  'reading-view': 'bookkeeping',
  reading: 'delivery',
  'read-done': 'delivery',
  answering: 'bookkeeping',
} as const satisfies Record<Phase, 'bookkeeping' | 'delivery'>;

const BOOKKEEPING_MEMBERS: readonly string[] = ['n', 'phase'];

/** Whether a part is bookkeeping: its phase is classified so and it carries no member beyond its number and phase. Anything else, including a phase the table does not know, is a delivery. */
export function isBookkeepingStep(members: Readonly<Record<string, unknown>>): boolean {
  const { phase } = members;
  if (typeof phase !== 'string' || !Object.hasOwn(STEP_PART_CLASS, phase)) return false;
  const cls: string = STEP_PART_CLASS[phase as Phase];
  return cls === 'bookkeeping' && Object.keys(members).every((key) => BOOKKEEPING_MEMBERS.includes(key));
}
