import { isIP } from 'node:net';
import { parseDocument } from 'yaml';
import type { EntityModel, MappingModel } from '../mapping/model.js';
import { addressClass } from './address.js';
import { LookupConfigError } from './error.js';
import { readLookupFile } from './file.js';
import {
  DEFAULT_RESULT_BYTES,
  DEFAULT_TIMEOUT_MS,
  ENV_NAME_PATTERN,
  ID_PATTERN,
  KIND_PATTERN,
  MAX_DESTINATIONS,
  MAX_FIELDS,
  MAX_LABEL_LENGTH,
  MAX_RESULT_BYTES,
  MAX_TIMEOUT_MS,
  MAX_URL_LENGTH,
  MIN_RESULT_BYTES,
  MIN_TIMEOUT_MS,
  PARAMETER_PATTERN,
} from './limits.js';
import { createLookupRegistry, type LookupField, type LookupRegistry } from './registry.js';

type Plain = Readonly<Record<string, unknown>>;

const isPlain = (value: unknown): value is Plain => typeof value === 'object' && value !== null && !Array.isArray(value);
const CONTROL = /[\u0000-\u001f\u007f]/u;

/** Every property name the mapping gives an entity type, the places a property can be named: a name outside them is not a mapped property. */
function mappedProperties(entity: EntityModel): ReadonlySet<string> {
  return new Set([
    entity.stableId,
    ...entity.titleProperties,
    ...entity.search,
    ...entity.reference,
    ...entity.pii,
    ...entity.filterable,
    ...(entity.sortable ?? []),
    ...Object.keys(entity.kinds ?? {}),
    ...Object.keys(entity.propertyDisplay ?? {}),
    ...entity.display.keyProperties,
    ...(entity.display.stateProperty === undefined ? [] : [entity.display.stateProperty]),
    ...(entity.identifierValueProperty === undefined ? [] : [entity.identifierValueProperty]),
  ]);
}

function mappedTypes(mapping: MappingModel): ReadonlyMap<string, ReadonlySet<string>> {
  const types = new Map<string, Set<string>>();
  for (const source of mapping.sources) {
    for (const entity of source.entities) {
      const known = types.get(entity.type) ?? new Set<string>();
      for (const property of mappedProperties(entity)) known.add(property);
      types.set(entity.type, known);
    }
  }
  return types;
}

const exactKeys = (entry: Plain, allowed: readonly string[]): string | undefined => Object.keys(entry).find((key) => !allowed.includes(key));

function urlProblem(text: unknown): { readonly url: URL } | { readonly problem: string } {
  if (typeof text !== 'string' || text === '' || text.length > MAX_URL_LENGTH) return { problem: 'has no usable `url`' };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { problem: 'has a `url` that is not a valid address (an IPv6 zone ID is refused)' };
  }
  if (url.protocol !== 'https:') return { problem: 'has a `url` that is not https' };
  if (url.username !== '' || url.password !== '') return { problem: 'has a `url` with credentials' };
  if (url.search !== '' || text.includes('?')) return { problem: 'has a `url` with a query' };
  if (url.hash !== '' || text.includes('#')) return { problem: 'has a `url` with a fragment' };
  if (url.hostname === '') return { problem: 'has a `url` with no host' };
  return { url };
}

/** Whether the normalized host is an IP address, and the one text the address checks read (WHATWG has already turned decimal, octal, hex and short forms into the canonical one). */
const literalOf = (hostname: string): string | undefined => {
  const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  return isIP(bare) === 0 ? undefined : bare;
};

function limitOf(value: unknown, fallback: number, min: number, max: number): number | undefined {
  if (value === undefined) return fallback;
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

function fieldsOf(value: unknown, types: ReadonlyMap<string, ReadonlySet<string>>): { readonly fields: LookupField[] } | { readonly problem: string } {
  if (!Array.isArray(value) || value.length === 0) return { problem: 'lists no `fields`' };
  if (value.length > MAX_FIELDS) return { problem: `lists more than ${MAX_FIELDS} fields` };
  const fields: LookupField[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of value.entries()) {
    const place = `field ${index + 1}`;
    if (!isPlain(raw) || exactKeys(raw, ['entityType', 'property', 'parameter']) !== undefined) return { problem: `${place} must hold only entityType, property and parameter` };
    const { entityType, property, parameter } = raw;
    if (typeof entityType !== 'string' || typeof property !== 'string' || typeof parameter !== 'string') return { problem: `${place} must hold text for entityType, property and parameter` };
    const known = types.get(entityType);
    if (known === undefined) return { problem: `${place} names an entity type the mapping does not hold` };
    if (!known.has(property)) return { problem: `${place} names a property the mapping does not hold for its entity type` };
    if (!PARAMETER_PATTERN.test(parameter)) return { problem: `${place} has a parameter name outside the label pattern` };
    const key = `${entityType}\u0000${parameter}`;
    if (seen.has(key)) return { problem: `${place} repeats a parameter name of its entity type` };
    seen.add(key);
    fields.push({ entityType, property, parameter });
  }
  return { fields };
}

/** Reads the operator's lookup file and turns it into the registry of destinations, or throws one refusal that names the destination and the problem and never a value. */
export function loadLookupConfig(path: string, mapping: MappingModel): LookupRegistry {
  const text = readLookupFile(path);
  const document = parseDocument(text, { uniqueKeys: true, logLevel: 'silent' });
  if (document.errors.length > 0 || document.warnings.length > 0) throw new LookupConfigError('is not valid YAML');
  let data: unknown;
  try {
    data = document.toJS({ maxAliasCount: 0 });
  } catch {
    throw new LookupConfigError('uses a YAML alias, which the format does not allow');
  }
  if (!isPlain(data) || exactKeys(data, ['destinations']) !== undefined || !Array.isArray(data.destinations)) throw new LookupConfigError('must hold only a list named `destinations`');
  if (data.destinations.length > MAX_DESTINATIONS) throw new LookupConfigError(`lists more than ${MAX_DESTINATIONS} destinations`);
  const types = mappedTypes(mapping);
  const ids = new Set<string>();
  const entries = data.destinations.map((raw: unknown, index: number) => {
    const named = isPlain(raw) && typeof raw.id === 'string' && ID_PATTERN.test(raw.id) ? `destination ${raw.id}` : `destination number ${index + 1}`;
    const refuse = (problem: string): never => {
      throw new LookupConfigError(`${named} ${problem}`);
    };
    if (!isPlain(raw)) return refuse('must be a mapping');
    const extra = exactKeys(raw, ['id', 'label', 'url', 'kind', 'fields', 'timeoutMs', 'maxResultBytes', 'credentialEnv', 'allowPrivateAddress']);
    if (extra !== undefined) return refuse('holds a key that is not part of the format');
    const { id, label, kind } = raw;
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) return refuse('has an `id` outside the label pattern');
    if (ids.has(id)) return refuse('repeats an `id`');
    ids.add(id);
    if (typeof label !== 'string' || label.trim() === '' || label.length > MAX_LABEL_LENGTH || CONTROL.test(label)) return refuse('has no usable `label`');
    if (typeof kind !== 'string' || !KIND_PATTERN.test(kind)) return refuse('has a `kind` outside the label pattern');
    const parsed = urlProblem(raw.url);
    if ('problem' in parsed) return refuse(parsed.problem);
    const { allowPrivateAddress } = raw;
    if (allowPrivateAddress !== undefined && typeof allowPrivateAddress !== 'boolean') return refuse('has an `allowPrivateAddress` that is not true or false');
    const allow = allowPrivateAddress === true;
    const literal = literalOf(parsed.url.hostname);
    if (literal !== undefined) {
      if (!allow) return refuse('has an IP address as its host without `allowPrivateAddress: true`');
      if (addressClass(literal) !== 'private') return refuse('has an IP address as its host that is never allowed');
    }
    const timeoutMs = limitOf(raw.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
    if (timeoutMs === undefined) return refuse(`has a \`timeoutMs\` outside ${MIN_TIMEOUT_MS} to ${MAX_TIMEOUT_MS}`);
    const maxResultBytes = limitOf(raw.maxResultBytes, DEFAULT_RESULT_BYTES, MIN_RESULT_BYTES, MAX_RESULT_BYTES);
    if (maxResultBytes === undefined) return refuse(`has a \`maxResultBytes\` outside ${MIN_RESULT_BYTES} to ${MAX_RESULT_BYTES}`);
    const { credentialEnv } = raw;
    if (credentialEnv !== undefined && (typeof credentialEnv !== 'string' || !ENV_NAME_PATTERN.test(credentialEnv))) return refuse('has a `credentialEnv` that is not a variable name');
    const fields = fieldsOf(raw.fields, types);
    if ('problem' in fields) return refuse(fields.problem);
    return {
      id,
      label: label.trim(),
      url: parsed.url.href,
      host: parsed.url.host,
      kind,
      fields: fields.fields,
      timeoutMs,
      maxResultBytes,
      ...(typeof credentialEnv === 'string' ? { credentialEnv } : {}),
      allowPrivateAddress: allow,
    };
  });
  return createLookupRegistry(entries);
}
