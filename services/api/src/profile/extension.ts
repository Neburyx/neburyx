import { constants } from 'node:os';
import type { OpenRunRecordRemoval, ProfileExtension, RunRecordRemoval, RunRecordRemovalContext } from '@neburyx/contracts';

export interface ExtensionLoader {
  readonly load: () => Promise<ProfileExtension>;
  /** The code of sign-in, loaded apart from the rest wherever a sign-in mode is set, so that it turns nothing else on. */
  readonly loadIdentity?: () => Promise<ProfileExtension>;
  /** The removal of old run records, loaded apart from the rest so that it runs whatever the AI and evidence settings say, and turns nothing on. */
  readonly loadRunRecordRemoval?: () => Promise<OpenRunRecordRemoval>;
}

export type ExtensionLoad = { readonly ok: true; readonly extension: ProfileExtension } | { readonly ok: false; readonly message: string; readonly cause?: string };

const API_URL_PREFIX = '/v1/';

export const NO_EXTENSION_MESSAGE = 'invalid configuration: the enterprise profile is on and this build has no enterprise code';
export const EXTENSION_LOAD_FAILED_MESSAGE = 'the enterprise code could not be loaded';
export const EXTENSION_LOGGER_FAILED_MESSAGE = 'the enterprise code could not take the logger';
export const EXTENSION_CONFIGURE_FAILED_MESSAGE = 'the enterprise code could not be configured';

/** Only the code or the name of an error, never its message, which may hold a path or a value. */
export function causeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : error instanceof Error ? error.name : undefined;
}

export const IDENTITY_LOAD_FAILED_MESSAGE = 'the sign-in code could not be loaded';
export const IDENTITY_CONFIGURE_FAILED_MESSAGE = 'the sign-in code could not be configured';
export const IDENTITY_NO_PERSON_MESSAGE = 'the sign-in code gave no way to know the person of a request';
export const IDENTITY_NO_SECOND_LOOK_MESSAGE = 'the sign-in code gave no way to read a person again';
export const IDENTITY_NO_POLICY_MESSAGE = 'the sign-in code gave no policy to decide what a person may do';
export const TYPE_RULES_NOT_ENFORCED_MESSAGE = 'invalid configuration: the loaded policy cannot enforce hidden_types';
export const IDENTITY_NO_CHECK_MESSAGE = 'the sign-in code gave no way to check a request';

const CAUSE_CODES: ReadonlySet<string> = new Set([...Object.keys(constants.errno), 'MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_REQUIRE_ESM', 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_UNSUPPORTED_DIR_IMPORT', 'ERR_DLOPEN_FAILED', 'ERR_UNKNOWN_FILE_EXTENSION']);
const CAUSE_CLASSES: ReadonlySet<string> = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'AggregateError', 'TimeoutError', 'AbortError']);

/** What may be logged of a failure of the sign-in code: a system or module error code or a known error class, never a text the error chose. */
export function identityCauseOf(error: unknown): string {
  const cause = causeOf(error);
  return cause !== undefined && (CAUSE_CODES.has(cause) || CAUSE_CLASSES.has(cause)) ? cause : 'other';
}

let registered: ExtensionLoader | undefined;

/** Called by the entry script of an image that carries enterprise code; Community code only reads the registry. */
export function registerProfileExtension(loader: ExtensionLoader): void {
  registered = loader;
}

export function registeredExtensionLoader(): ExtensionLoader | undefined {
  return registered;
}

export function clearRegisteredExtension(): void {
  registered = undefined;
}

export async function startRunRecordRemoval(loader: ExtensionLoader | undefined, context: RunRecordRemovalContext): Promise<RunRecordRemoval | undefined> {
  if (loader?.loadRunRecordRemoval === undefined) return undefined;
  try {
    const open = await loader.loadRunRecordRemoval();
    return open(context);
  } catch (error) {
    context.logger.warn({ event: 'run-records.removal_not_started', cause: causeOf(error) }, 'old run records are not being removed: the removal could not be started');
    return undefined;
  }
}

export async function loadProfileExtension(loader: ExtensionLoader | undefined): Promise<ExtensionLoad> {
  if (loader === undefined) return { ok: false, message: NO_EXTENSION_MESSAGE };
  let extension: ProfileExtension;
  try {
    extension = await loader.load();
  } catch (error) {
    const cause = causeOf(error);
    return { ok: false, message: EXTENSION_LOAD_FAILED_MESSAGE, ...(cause === undefined ? {} : { cause }) };
  }
  for (const group of extension.routeGroups) {
    for (const route of group.routes) {
      if (route.method !== 'GET' && route.method !== 'POST') {
        return { ok: false, message: `the enterprise route ${String(route.method)} ${route.url} has a method other than GET or POST` };
      }
      if ((route.method === 'POST') !== (route.requestSchema !== undefined)) {
        return { ok: false, message: `the enterprise route ${route.method} ${route.url} ${route.method === 'POST' ? 'has no request schema' : 'has a request schema but is not a POST'}` };
      }
      if (route.permission !== 'principal') {
        return { ok: false, message: `the enterprise route ${route.method} ${route.url} does not declare the principal permission` };
      }
      if (!route.url.startsWith(API_URL_PREFIX)) {
        return { ok: false, message: `the enterprise route ${route.method} ${route.url} is outside ${API_URL_PREFIX}` };
      }
    }
  }
  return { ok: true, extension };
}

/** Loads the sign-in code of a loader that has it. It may declare sign-in routes only: nothing it brings is behind an AI or evidence setting. */
export async function loadIdentityExtension(loader: Required<Pick<ExtensionLoader, 'loadIdentity'>>): Promise<ExtensionLoad> {
  try {
    const extension = await loader.loadIdentity();
    if (extension.routeGroups.length > 0) return { ok: false, message: IDENTITY_LOAD_FAILED_MESSAGE };
    return { ok: true, extension };
  } catch (error) {
    return { ok: false, message: IDENTITY_LOAD_FAILED_MESSAGE, cause: identityCauseOf(error) };
  }
}
