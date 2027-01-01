/**
 * The actions whose success changes what an installation is set to do or who may do it, for "Recent changes". Sign-ins, a person's
 * own password change or recovery and the membership a sign-in carries are no such change. A test holds every documented action
 * to being listed here or there as none; the web client has a sentence for each.
 */
export const CHANGE_ACTIONS: readonly string[] = [
  'admin.settings.update',
  'admin.limits.update',
  'admin.grants.update',
  'user.role.changed',
  'team.create',
  'team.rename',
  'team.delete',
  'team.member.add',
  'team.member.remove',
  'user.invite',
  'user.invite.revoke',
  'user.recovery_link.revoke',
  'user.invite.redeem',
  'user.disable',
  'user.enable',
  'user.investigations.transfer',
  'user.password_reset',
  'user.authenticator_reset',
  'user.break_glass.create',
  'user.break_glass.replace',
  'user.break_glass.unlock',
  'source.type_rules.record',
  'source.rebind',
];
