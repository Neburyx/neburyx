import { adminLimitKeys, SETTING_NAMES, actionName, type AdminAuditDetail, type AdminAuditEvent, type SettingKey } from '@neburyx/contracts';
import { detailValue } from './audit-labels.js';
import { LIMIT_FORMS } from './limit-names.js';

/** One limit of a save, as the Change history writes it: the Audit log releases it as `8000 to 5000`, or `none to 5000` for a first one. */
function limitChange({ field, value }: AdminAuditDetail): string[] {
  const key = adminLimitKeys.find((each) => each === field);
  if (key === undefined) return [];
  const { short, format } = LIMIT_FORMS[key];
  const [from, to] = String(value).split(' to ').map((part) => (part === 'none' ? undefined : format(Number(part))));
  return to === undefined ? [] : [`${short.toLowerCase()} ${from === undefined ? '' : `${from} → `}${to}`];
}

type Say = (event: AdminAuditEvent, facts: { readonly source: string | undefined; readonly person: string | undefined; readonly of: (field: string) => string | undefined }) => string | undefined;

const account = (what: string): Say => (_event, { person }) => (person === undefined ? undefined : `Account · ${person} · ${what}`);
const emergency = (what: string): Say => (_event, { person }) => (person === undefined ? undefined : `Emergency account · ${person} · ${what}`);

const GRANTS: Readonly<Record<string, (source: string) => string>> = {
  granted: (source) => `added ${source}`,
  revoked: (source) => `removed ${source}`,
  'sensitive-on': (source) => `sensitive values of ${source} allowed`,
  'sensitive-off': (source) => `sensitive values of ${source} no longer allowed`,
};

/**
 * One sentence for each change that names more than its action does, from what the Audit log releases of the event and nothing else.
 * An invitation or a recovery link is recorded against the link, not against a person, so those keep the action's name.
 */
const SENTENCES: Readonly<Record<string, Say>> = {
  'admin.settings.update': (event, { of }) => {
    const key = event.resource?.ref;
    const to = of('settingAfter');
    return key === undefined || key === null || !Object.hasOwn(SETTING_NAMES, key) || to === undefined ? undefined : `Feature switch · ${SETTING_NAMES[key as SettingKey]} · ${to}`;
  },
  'admin.limits.update': (event, { source }) => {
    const changed = event.details.flatMap(limitChange);
    return source === undefined || changed.length === 0 ? undefined : `Query budget · ${source} · ${changed.join(', ')}`;
  },
  'admin.grants.update': (_event, { source, person, of }) => {
    const change = of('change');
    const said = source === undefined || change === undefined ? undefined : GRANTS[change]?.(source);
    const sensitive = change === 'granted' && of('viewSensitive') === 'Yes' ? ' with sensitive values' : '';
    return person === undefined || said === undefined ? undefined : `Role grant · ${person} · ${said}${sensitive}`;
  },
  // written by the person's own sign-in, so the actor is the person whose role changed
  'user.role.changed': (event, { of }) => {
    const from = of('fromRole');
    const to = of('toRole');
    return from === undefined || to === undefined ? undefined : `Role · ${event.actor.name} · ${from} → ${to}`;
  },
  // written when the person accepts, so the actor is that person
  'user.invite.redeem': (event) => `Invitation · ${event.actor.name} · accepted`,
  'user.disable': account('disabled'),
  'user.enable': account('enabled'),
  'user.investigations.transfer': (_event, { person, of }) => {
    const to = of('toAccount');
    return person === undefined || to === undefined ? undefined : `Account · ${person} · investigations transferred to ${to}`;
  },
  'user.break_glass.create': emergency('created'),
  'user.break_glass.replace': emergency('replaced'),
  'user.break_glass.unlock': emergency('unlocked'),
  'source.type_rules.record': (_event, { source }) => (source === undefined ? undefined : `Type rules · ${source} · recorded`),
  'source.rebind': (_event, { source }) => (source === undefined ? undefined : `Source identity · ${source} · saved investigations moved`),
};

/** What a change was, in words; the action's name alone where the event names no one or its details cannot be told. */
export function changeText(event: AdminAuditEvent): string {
  const of = (field: string) => {
    const detail = event.details.find((each) => each.field === field);
    return detail === undefined ? undefined : detailValue(detail);
  };
  const person = event.resource?.type === 'user' ? event.resource.name : undefined;
  const said = event.detailsUnavailable ? undefined : SENTENCES[event.action]?.(event, { source: event.source?.name, person, of });
  return said ?? actionName(event.action);
}
