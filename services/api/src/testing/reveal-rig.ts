import { rmSync } from 'node:fs';
import { REVEAL_MARKER_HEADER } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { SENSITIVE_ACCESS_ACTION } from '../masking/reveal.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, PolicyProvider, Principal, Seams } from '../seams/seams.js';
import { memoryAppStore } from './app-store.js';
import { entityRows, plainNode } from './entity-fixtures.js';
import { LOCAL_PRINCIPAL, TEST_REFERENCE_KEYS, TestExecutor } from './gate.js';
import { baseSource, fileOf } from './mapping.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from './search-fixtures.js';
import { testSourceGate } from './source-gate.js';
import { makeWebRoot } from './web-root.js';

export const EMAIL = 'ivo.lowe@example.test';
export const PHONE = '+1-555-0107';

const ENTITIES = [{ type: 'person', label: 'Person', stable_id: 'personId', pii: [{ property: 'email', class: 'email' }, { property: 'phone', class: 'phone' }] }];

/** Two sources, `demo` and `second`, of one entity type whose email and phone are personal data. */
export const REVEAL_MAPPING = parseMapping(fileOf(baseSource({ id: 'demo', entities: ENTITIES, relationships: [] }), baseSource({ id: 'second', entities: ENTITIES, relationships: [] })), 'neburyx.yaml');

/** An Investigator who holds the sensitive-properties grant on both sources. */
export const GRANT_HOLDER: Principal = { ...LOCAL_PRINCIPAL, role: 'investigator', grantsVersion: 3, grants: [{ sourceId: 'demo', viewSensitive: true }, { sourceId: 'second', viewSensitive: true }] };

export const PERSON_PATH = '/v1/entities/demo/person/p-1';

const webRoot = makeWebRoot();
export const removeRevealRig = (): void => rmSync(webRoot, { recursive: true, force: true });

export interface RevealRigOptions {
  readonly policy?: PolicyProvider;
  readonly principal?: Principal | (() => Principal | Promise<Principal>);
  /** Whether the writer of this event, durable or queued, refuses it. */
  readonly fails?: (event: AuditEvent) => boolean;
  /** What the durable writer waits for before it stores this event. */
  readonly held?: (event: AuditEvent) => Promise<void>;
}

/** The application with the real gate and role policy over a scripted source that answers one person with an email and a phone number. */
export function revealRig({ policy = createRolePolicy({ reveal: true }), principal = GRANT_HOLDER, fails = () => false, held = () => Promise.resolve() }: RevealRigOptions = {}) {
  const source = REVEAL_MAPPING.sources[0];
  if (source === undefined) throw new Error('the mapping has no source');
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), () => Promise.resolve(entityRows(plainNode(['Person'], { personId: 'p-1', email: EMAIL, phone: PHONE })))));
  /** The events of the durable writer, and in `readsBefore` how many reads had reached the source when each was stored. */
  const events: AuditEvent[] = [];
  const readsBefore: number[] = [];
  const queued: AuditEvent[] = [];
  const store = (into: AuditEvent[], event: AuditEvent): void => {
    if (fails(event)) throw new Error('the store refused the event');
    into.push(event);
  };
  const readAudit = {
    async record(event: AuditEvent): Promise<void> {
      await held(event);
      store(events, event);
      readsBefore.push(executor.calls.length);
    },
    close: () => Promise.resolve(),
  };
  const audit = { record: (event: AuditEvent) => Promise.resolve().then(() => store(queued, event)), close: () => Promise.resolve() };
  const resolve = () => Promise.resolve(typeof principal === 'function' ? principal() : principal);
  const seams: Seams = { ...communitySeams(), policy, readAudit, audit, principals: { resolve } };
  const gate = testSourceGate(REVEAL_MAPPING, { executor, seams, referenceKeys: TEST_REFERENCE_KEYS }).gate;
  const app = () => buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping: REVEAL_MAPPING, seams, gate, referenceKeys: TEST_REFERENCE_KEYS });
  const get = async (path: string) => {
    const built = await app();
    const response = await built.inject({ method: 'GET', url: path });
    await built.close();
    return response;
  };
  /** The requests of one running application, so that what it remembers carries from one to the next. */
  const running = async () => {
    const built = await app();
    const reveal = (marker: string | undefined, path = PERSON_PATH) => built.inject({ method: 'GET', url: `${path}?mask=false`, ...(marker === undefined ? {} : { headers: { [REVEAL_MARKER_HEADER]: marker } }) });
    return { reveal, close: () => built.close() };
  };
  return { executor, events, readsBefore, queued, seams, gate, get, running };
}

export const revealsIn = (events: readonly AuditEvent[]): AuditEvent[] => events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION);
