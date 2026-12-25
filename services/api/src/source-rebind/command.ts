import { randomBytes } from 'node:crypto';
import type { AuditSinkContext } from '@neburyx/contracts';
import { createAppStore, type AppStore } from '../app-store.js';
import { createSigner, deriveAuditPayloadKey } from '../ask/signing-key.js';
import { createAuditStore, type AuditStore } from '../audit/store-sink.js';
import { SOURCE_REBIND_USAGE, parseRebindArgs } from '../commands.js';
import { ConfigError, parseKeyedCommandConfig } from '../config.js';
import { databaseMessage } from '../database-errors.js';
import { uuidv7 } from '../identity/uuid.js';
import { MappingError } from '../mapping/diagnostics.js';
import { loadMappingFile } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { fileURLToPath } from 'node:url';

const SHIPPED_MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));
const USAGE_ERROR = 2;
const FAILURE = 1;
const REBIND_AUDIT_ACTION = 'source.rebind';
/** One event, written through the rebind's own transaction: the pool of the writer is not used for it. */
const AUDIT_POOL_SIZE = 1;
const AUDIT_TIMEOUT_MS = 5000;

class EventNotStored extends Error {}

type RebindStore = Pick<AppStore, 'rebindSource' | 'close'>;

export interface RebindIo {
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
  /** Asks the operator to type the source ID again; absent when there is no terminal to ask on. */
  readonly ask?: (question: string) => Promise<string>;
  readonly migrationsDirectory?: string;
  readonly openStore?: (url: string, directory: string) => RebindStore;
  /** Opens the writer of the event of a rebind; the tests give a stand-in. */
  readonly openAuditStore?: (context: AuditSinkContext) => AuditStore;
}


/**
 * `neburyx source rebind <id> [--confirm <id>]`: after the operator types the source's ID again, sets the stored identity hash of every investigation of that source to the one the source has now.
 * The event of the change is written in the transaction of the change, so a rebind that cannot be recorded changes nothing.
 * It reads no source and prints no address, login, database name or hash. Exit 0 when done (also when nothing needed rebinding), 1 for a refusal or a failure, 2 for a usage error.
 */
export async function runSourceRebindCommand(args: readonly string[], env: Readonly<Record<string, string | undefined>>, io: RebindIo): Promise<number> {
  const parsed = parseRebindArgs(args);
  if (parsed === undefined) {
    io.stderr.write(SOURCE_REBIND_USAGE);
    return USAGE_ERROR;
  }
  const typed = parsed.confirm ?? (io.ask === undefined ? undefined : await io.ask(`Type the source ID ${parsed.id} again to confirm: `));
  if (typed === undefined) {
    io.stderr.write(`${SOURCE_REBIND_USAGE}no terminal to confirm on: pass --confirm with the source ID\n`);
    return USAGE_ERROR;
  }
  if (typed !== parsed.id) {
    io.stderr.write('the confirmation does not match the source ID; nothing was changed\n');
    return USAGE_ERROR;
  }

  let config;
  try {
    config = parseKeyedCommandConfig(env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    io.stderr.write(`${error.message}\n`);
    return FAILURE;
  }
  if (config.mappingPath === undefined) {
    io.stderr.write('source rebind needs NEBURYX_CONFIG, the path of the mapping file\n');
    return FAILURE;
  }
  let mapping;
  try {
    mapping = loadMappingFile(config.mappingPath);
  } catch (error) {
    if (!(error instanceof MappingError)) throw error;
    io.stderr.write('the mapping file could not be loaded; neburyx test-source shows why\n');
    return FAILURE;
  }
  const source = mapping.sources.find((candidate) => candidate.id === parsed.id);
  if (source === undefined) {
    io.stderr.write(`no such source: ${parsed.id}\n`);
    return FAILURE;
  }

  const store = (io.openStore ?? ((url, directory) => createAppStore(url, () => undefined, { migrationsDirectory: directory })))(config.databaseUrl, io.migrationsDirectory ?? SHIPPED_MIGRATIONS);
  const identityHash = identityHashOf(source);
  // the trail is copied to other systems and an address is easy to guess, so the identities in the event are keyed; with no key set they are keyed for this run alone, as the API does for what it keeps
  const keyed = createSigner(deriveAuditPayloadKey(config.cursorKey ?? randomBytes(32)));
  const auditStore = (io.openAuditStore ?? createAuditStore)({ databaseUrl: config.databaseUrl, poolSize: AUDIT_POOL_SIZE, connectionTimeoutMs: AUDIT_TIMEOUT_MS, statementTimeoutMs: AUDIT_TIMEOUT_MS, queryTimeoutMs: AUDIT_TIMEOUT_MS, newId: uuidv7, onConnectionError: () => undefined });
  try {
    const result = await store.rebindSource(source.id, identityHash, async (change, transaction) => {
      const rebind = { identityHash: keyed(identityHash), investigations: change.investigations, oldIdentityHashes: change.oldIdentityHashes.map(keyed).sort(), oldIdentityHashCount: change.oldIdentityHashCount };
      try {
        await auditStore.sink.record({ actorId: 'system', actorRole: 'system', action: REBIND_AUDIT_ACTION, result: 'success', sourceId: source.id, traceId: `tr-cli-${Date.now()}`, detail: { rebind } }, { transaction });
      } catch {
        throw new EventNotStored();
      }
    });
    switch (result.outcome) {
      case 'unknown-source':
        io.stderr.write(`no such source: ${parsed.id}\n`);
        return FAILURE;
      case 'not-synced':
        io.stderr.write('the database does not hold this connection yet; start the API once so that it syncs the source, then run this again\n');
        return FAILURE;
      case 'not-tested':
        io.stderr.write(`this connection has not been tested; run neburyx test-source --name ${parsed.id} first, then run this again\n`);
        return FAILURE;
      case 'rebound':
        io.stdout.write(`Source: ${source.id}\nInvestigations rebound: ${result.count}\n`);
        return 0;
    }
  } catch (error) {
    // the sentences name nothing of the connection: no address, login, database name or hash
    const unrecorded = error instanceof EventNotStored ? 'the event of the rebind could not be stored; nothing was changed\n' : undefined;
    io.stderr.write(unrecorded ?? databaseMessage(error) ?? 'the source could not be rebound; nothing was changed\n');
    return FAILURE;
  } finally {
    await auditStore.close();
    await store.close();
  }
}
