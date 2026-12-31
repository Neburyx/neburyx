import { SETTING_NAMES, actionName, type AdminAuditEvent, type SettingKey } from '@neburyx/contracts';
import { detailName, detailValue } from './audit-labels.js';

type Say = (event: AdminAuditEvent, facts: { readonly source: string | undefined; readonly person: string | undefined; readonly of: (field: string) => string | undefined }) => string | undefined;

const person = (words: string): Say => (_event, facts) => (facts.person === undefined ? undefined : `${words} ${facts.person}`);

const GRANTS: Readonly<Record<string, (person: string, source: string) => string>> = {
  granted: (who, source) => `${who} was given access to ${source}`,
  revoked: (who, source) => `${who} lost access to ${source}`,
  'sensitive-on': (who, source) => `${who} may now see sensitive values of ${source}`,
  'sensitive-off': (who, source) => `${who} may no longer see sensitive values of ${source}`,
};

/** One sentence for each change the overview lists, from what the Audit log releases of the event and nothing else. */
const SENTENCES: Readonly<Record<string, Say>> = {
  'admin.settings.update': (event, { of }) => {
    const key = event.resource?.ref;
    const to = of('settingAfter');
    return key === undefined || key === null || !Object.hasOwn(SETTING_NAMES, key) || to === undefined ? undefined : `${SETTING_NAMES[key as SettingKey]} turned ${to}`;
  },
  'admin.limits.update': (event, { source }) => {
    const changed = event.details.filter((detail) => detail.field !== 'limitsVersion').map((detail) => `${detailName(detail)} ${detailValue(detail)}`);
    return source === undefined || changed.length === 0 ? undefined : `Query limits of ${source} changed: ${changed.join(', ')}`;
  },
  'admin.grants.update': (_event, { source, person: who, of }) => {
    const change = of('change');
    return source === undefined || who === undefined || change === undefined ? undefined : GRANTS[change]?.(who, source);
  },
  'user.role.changed': (_event, { person: who, of }) => {
    const from = of('fromRole');
    const to = of('toRole');
    return who === undefined || from === undefined || to === undefined ? undefined : `Role of ${who} changed from ${from} to ${to}`;
  },
  'user.invite': person('Invited'),
  'user.invite.revoke': person('Withdrew the invitation of'),
  'user.invite.redeem': (_event, { person: who }) => (who === undefined ? undefined : `${who} accepted their invitation`),
  'user.disable': person('Disabled'),
  'user.enable': person('Enabled'),
  'user.password_reset': person('Reset the password of'),
  'user.authenticator_reset': person('Reset the authenticator of'),
  'user.break_glass.create': person('Created the emergency account'),
  'user.break_glass.replace': person('Replaced the emergency account'),
  'user.break_glass.unlock': person('Unlocked the emergency account'),
  'source.type_rules.record': (_event, { source }) => (source === undefined ? undefined : `Type rules of ${source} recorded`),
  'source.rebind': (_event, { source }) => (source === undefined ? undefined : `Saved investigations of ${source} moved to its new identity`),
};

/** What a change was, in words; the action's name alone where the event's details cannot be told. */
export function changeText(event: AdminAuditEvent): string {
  const of = (field: string) => {
    const detail = event.details.find((each) => each.field === field);
    return detail === undefined ? undefined : detailValue(detail);
  };
  const who = event.resource?.type === 'user' ? event.resource.name : undefined;
  const said = event.detailsUnavailable ? undefined : SENTENCES[event.action]?.(event, { source: event.source?.name, person: who, of });
  return said ?? actionName(event.action);
}
