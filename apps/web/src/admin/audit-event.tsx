import type { ReactNode } from 'react';
import type { AdminAuditDetail, AdminAuditEvent, SettingKey } from '@neburyx/contracts';
import { actionName, detailName, detailValue, roleName, utcClock, utcDay } from './audit-labels.js';
import { SidePanel } from './side-panel.js';
import { SETTING_NAMES } from './setting-names.js';

export function ResultPill({ result }: { readonly result: AdminAuditEvent['result'] }) {
  return <span className={`pill audit-result audit-result-${result}`}>{result}</span>;
}

const RESOURCE_NAMES: Readonly<Record<string, string>> = {
  'agent-run': 'Agent run',
  'ask-intent': 'Question',
  audit_partition: 'Audit partition',
  'checked-list': 'Checked list',
  entity: 'Entity',
  evidence_pack: 'Evidence pack',
  investigation: 'Investigation',
  'lookup-approval': 'Lookup approval',
  pattern: 'Pattern',
  'ranked-read-too-costly': 'Ranked read',
  request: 'Request',
  screening: 'Screening',
  user: 'User',
  user_invite: 'Invite',
  view: 'Saved view',
};

/** A user account is told by its name; an invite's long id is shown in the panel only. */
export function resourceName(resource: AdminAuditEvent['resource'], place: 'table' | 'panel' = 'table'): string {
  if (resource === null) return '–';
  if (resource.name !== undefined) return resource.name;
  // a setting is told by its feature’s name, never by its key
  if (resource.type === 'setting' && resource.ref !== null) return Object.hasOwn(SETTING_NAMES, resource.ref) ? SETTING_NAMES[resource.ref as SettingKey] : 'Console setting';
  const name = Object.hasOwn(RESOURCE_NAMES, resource.type) ? RESOURCE_NAMES[resource.type] ?? resource.type : resource.type;
  return resource.ref === null || (resource.type === 'user_invite' && place === 'table') ? name : `${name} ${resource.ref}`;
}

function Fact({ label, value, code = false }: { readonly label: string; readonly value: ReactNode; readonly code?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={code ? 'audit-panel-code' : undefined}>{value}</dd>
    </div>
  );
}

const CODE_FIELDS: ReadonlySet<AdminAuditDetail['field']> = new Set(['model', 'promptId', 'promptVersion']);

/** The measures of an event as facts; the tokens of both directions are one fact where both are recorded. */
function detailFacts(details: readonly AdminAuditDetail[]) {
  const tokens = (field: 'tokensIn' | 'tokensOut') => details.find((detail) => detail.field === field);
  const [sent, received] = [tokens('tokensIn'), tokens('tokensOut')];
  return details.map((detail) => {
    if (sent !== undefined && received !== undefined) {
      if (detail === received) return null;
      if (detail === sent) return <Fact key="tokens" label="Tokens in / out" value={`${detailValue(sent)} / ${detailValue(received)}`} />;
    }
    return <Fact key={`${detail.role ?? ''}.${detail.field}`} label={detailName(detail)} value={detailValue(detail)} code={CODE_FIELDS.has(detail.field)} />;
  });
}

/** Everything one row holds, beside the table. */
export function AuditEventPanel({ event, onClose }: { readonly event: AdminAuditEvent; readonly onClose: () => void }) {
  return (
    <SidePanel title={actionName(event.action)} closeLabel="Close event" focusKey={event.id} className="audit-panel" onClose={onClose}>
      <p><ResultPill result={event.result} /></p>
      <p><time dateTime={event.at}>{utcDay(event.at)}, {utcClock(event.at)} UTC</time></p>
      <dl>
        <Fact label="Actor" value={event.actor.name} />
        <Fact label="Role" value={roleName(event.role)} />
        <Fact label="Action code" value={event.action} />
        <Fact label="Investigation" value={event.caseRef ?? '–'} code />
        <Fact label="Source" value={event.source === null ? '–' : `${event.source.name} · read-only`} />
        <Fact label="Resource" value={resourceName(event.resource, 'panel')} />
        {detailFacts(event.details)}
        <Fact label="Status" value={<ResultPill result={event.result} />} />
      </dl>
      {event.detailsUnavailable ? <p>Details unavailable</p> : null}
      <p className="audit-panel-note">No prompt, query text or summary text is stored.</p>
    </SidePanel>
  );
}
