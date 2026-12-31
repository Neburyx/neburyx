import type { AdminSource, SourceSummary } from '@neburyx/contracts';
import { VALUE_BYTES_DEFAULT, RANKED_READ_MAX_NEIGHBORS } from '../mapping/budgets.js';
import { effectiveBudgets, type SavedRead } from '../mapping/limits.js';
import type { SourceModel } from '../mapping/model.js';

/** The driver accepts routing context in a URI. Only its destination and transport belong in the table. */
export function safeConnection(uri: string): AdminSource['connection'] {
  try {
    const { hostname, protocol, port } = new URL(uri);
    const transport = /^(?:neo4j|bolt)(?:\+(s|ssc))?:$/.exec(protocol);
    if (transport === null || !/^[a-zA-Z0-9._-]+$|^\[[a-fA-F0-9:.]+\]$/.test(hostname)) return null;
    const effective = port === '' ? 7687 : Number(port);
    if (effective < 1 || effective > 65535) return null;
    return { host: hostname, port: effective, tls: transport[1] === 's' ? 'required' : transport[1] === 'ssc' ? 'self-signed' : 'off' };
  } catch {
    return null;
  }
}

type LastCheck = NonNullable<AdminSource['lastCheck']>;
type Test = NonNullable<SourceSummary['lastTest']>;

function verificationOf(check: Test, version: string | null): LastCheck['verification'] {
  if (version === null || check.loginCanWrite === null || check.readOnlyCheck === 'not-verified') return 'unknown';
  if (check.loginCanWrite) return 'writable';
  if (check.versionSupported !== true) return 'unknown';
  return check.readOnlyCheck;
}

function storedCheck(check: SourceSummary['lastTest']): LastCheck | null {
  if (check === null) return null;
  const reported = check.server?.version;
  const version = reported !== undefined && /^\d+\.\d+(?:\.\d+)?$/.test(reported) ? reported : null;
  return { at: check.checkedAt, version, outcome: check.outcome, verification: verificationOf(check, version) };
}

function limitsOf(source: SourceModel, saved: SavedRead): AdminSource['limits'] {
  if (saved === 'unavailable') return null;
  const current = effectiveBudgets(source, saved.get(source.id));
  return {
    maxPage: current.maxPage,
    defaultPage: current.defaultPage,
    maxHops: current.maxHops,
    timeoutMs: current.timeoutMs,
    pathResultsCap: current.pathResultsCap,
    userConcurrency: current.userConcurrency,
    sourceConcurrency: current.sourceConcurrency,
    queueWaitMs: current.queueWaitMs,
    breakerFailures: current.breakerFailures,
    breakerWindowMs: current.breakerWindowMs,
    breakerCooldownMs: current.breakerCooldownMs,
    requestsPerMinute: current.requestsPerMinute,
    heavyOpThreshold: current.heavyOpThreshold,
    maxValueBytes: current.maxValueBytes ?? VALUE_BYTES_DEFAULT,
    rankedReadMaxNeighbors: current.rankedReadMaxNeighbors ?? RANKED_READ_MAX_NEIGHBORS,
  };
}

/** A summary has already had the reader's view applied and its stored report matched to the current connection and mapping. */
export function adminRow(item: SourceSummary, source: SourceModel | undefined, total?: number, saved: SavedRead = new Map()): AdminSource {
  const { id, alias, state, synthetic, mappingSummary } = item;
  const visible = mappingSummary !== null && source?.id === id;
  return {
    id,
    alias,
    state,
    synthetic,
    mappingSummary: visible ? mappingSummary : null,
    identity: visible ? 'service-principal' : null,
    connection: visible ? safeConnection(source.uri) : null,
    secretReference: visible ? source.auth.passwordEnv : null,
    lastCheck: visible ? storedCheck(item.lastTest) : null,
    limits: visible ? limitsOf(source, saved) : null,
    users: visible ? total ?? null : null,
  };
}
