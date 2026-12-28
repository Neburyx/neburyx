import { subscribe } from 'node:diagnostics_channel';
import { CLIENT_SECRET } from '@neburyx/test-idp';
import type { ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import { useInstallations } from '../../../services/api/src/testing/installation.js';
import { PASSWORD, WRONG_PASSWORD } from '../../../services/api/src/testing/sign-in-rig.js';
import { CLIENT_ADDRESS, useLogSink } from './marked-events.js';

const PROPERTY = 'remark';
/** What every node of a marked source holds under a property that every marked mapping shows. */
export const MARKED_PROPERTY = marked('property');
export const MARKED_CONNECTION = { uri: `neo4j+s://${marked('host')}.example.test:7687`, database: marked('database') };
export const SOURCE_LOGIN = marked('source-login');
export const SOURCE_PASSWORD = marked('source-password');
/** The host of the links a mapping makes to records outside. */
export const RECORDS_HOST = `${marked('records')}.example.test`;
/** The sign-in names of the people of an installation with local accounts. */
const NAMES = { first: marked('ada.example'), second: marked('bea.example'), nogroup: marked('cal.example') };

const MARKED_ENV = {
  DEMO_USER: SOURCE_LOGIN,
  DEMO_PASSWORD: SOURCE_PASSWORD,
  NEBURYX_ASK_API_KEY: marked('model-key'),
  NEBURYX_AUDIT_SINKS: 'postgres,stdout',
};

export const DEFAULT_ENTITIES = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId', link: `https://${RECORDS_HOST}/w/{widgetId}` },
  { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' },
];

interface Hooked {
  addHook(name: 'onRequest', hook: (request: { readonly headers: Record<string, unknown> }) => Promise<void>): unknown;
}

const isInitialization = (message: unknown): message is { readonly fastify: Hooked } => typeof message === 'object' && message !== null && 'fastify' in message;

/** Every request of an application made from here on is told, by the proxy its installation trusts, to come from one address, so an event that holds the address is seen. */
function comeFromOneAddress(): void {
  subscribe('fastify.initialization', (message) => {
    if (!isInitialization(message)) return;
    message.fastify.addHook('onRequest', async (request) => void (request.headers['x-forwarded-for'] = CLIENT_ADDRESS));
  });
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The value with the marked property put on every node in it, one in a path or a list as much as one on its own. */
function withProperty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withProperty);
  if (!isRecord(value)) return value;
  const held = Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, name === 'properties' ? inner : withProperty(inner)]));
  return value['$type'] === 'node' && isRecord(value['properties']) ? { ...held, properties: { ...value['properties'], [PROPERTY]: MARKED_PROPERTY } } : held;
}

const markedRows = (outcome: ExecuteOutcome): ExecuteOutcome =>
  outcome.status === 'rows' ? { ...outcome, rows: outcome.rows.map((row) => Object.fromEntries(Object.entries(row).map(([name, held]) => [name, withProperty(held)]))) } : outcome;

/** The declarations of an installation with the connection of its source marked and the marked property shown for every entity type. */
function markedSource(declares: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const entities: unknown = declares['entities'] ?? DEFAULT_ENTITIES;
  if (!Array.isArray(entities)) throw new Error('the declared entities are a list');
  return { ...MARKED_CONNECTION, ...declares, entities: entities.map((entity: unknown) => (isRecord(entity) ? { display: { key_properties: [PROPERTY] }, ...entity } : entity)) };
}

type Install = ReturnType<typeof useInstallations>;

/**
 * The installations of `useInstallations` with marked values wherever a person, the source or the mapping gives one: the connection and login of the source, a property of every node, the names of
 * local accounts and the address of every client. The log sink is on and its lines are kept.
 */
export function useMarkedInstallations(options: Parameters<typeof useInstallations>[0]): Install {
  // registered before the hooks of the installations, so it reads the log last, once the applications are closed
  useLogSink([CLIENT_SECRET, PASSWORD, WRONG_PASSWORD]);
  comeFromOneAddress();
  const install = useInstallations(options);
  return async (mode, { declares = {}, env = {}, ...others } = {}) => {
    const app = await install(mode, { ...others, declares: markedSource(declares), env: { ...MARKED_ENV, ...env } });
    const execute = app.executor.execute.bind(app.executor);
    app.executor.execute = async (call) => markedRows(await execute(call));
    if (mode === 'user_based') Object.assign(app.people, NAMES);
    return app;
  };
}
