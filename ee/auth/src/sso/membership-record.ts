import type { AuditEvent, AuditSink, ExtensionLogger } from '@neburyx/contracts';
import type { MembershipChange } from './teams.js';

const MEMBERSHIP_CHANGE_ACTION = 'team.membership.changed';

export interface MembershipRecordOptions {
  /** The queued handle: a membership gives no access, so no sign-in is refused for this record. */
  readonly audit: AuditSink | undefined;
  readonly logger: ExtensionLogger | undefined;
}

/** Records, after the commit, how many memberships a sign-in made and ended; one that changed none is not recorded. Never rejects: the person is signed in by now. */
export async function recordMemberships({ audit, logger }: MembershipRecordOptions, actor: Pick<AuditEvent, 'actorId' | 'actorRole' | 'traceId'>, membershipChange: MembershipChange): Promise<void> {
  if (membershipChange.added + membershipChange.removed === 0) return;
  const lost = (): void => {
    try {
      logger?.warn({ event: 'identity.audit_failed', traceId: actor.traceId }, 'a change of team memberships could not be recorded');
    } catch {
      // the sign-in is committed: a log that cannot be written must not refuse it
    }
  };
  if (audit === undefined) return lost();
  try {
    await audit.record({ ...actor, action: MEMBERSHIP_CHANGE_ACTION, result: 'success', detail: { membershipChange } });
  } catch {
    lost();
  }
}
