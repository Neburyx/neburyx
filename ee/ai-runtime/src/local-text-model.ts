import './tracing-guard-load.js';
import { createLocalModel, type LocalModelOptions } from '@neburyx-kit/llm-providers';
import type { TextModel } from '@neburyx-kit/llm-runtime';

/** Thrown when the address of the local server is not one the settings allow; it names the setting and never holds the value. */
export class LocalProviderSettingError extends Error {
  override readonly name = 'LocalProviderSettingError';
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

export type LocalTextModelOptions = LocalModelOptions;

/** The options of the local text model under the name the settings code has always used. */
export type LocalProviderOptions = LocalTextModelOptions;

/** The origin of the address, or a setting error that names the setting and never the value; a path, query or fragment on it has never been part of the call. */
function originOf(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new LocalProviderSettingError('the local server address is not an address');
  }
  if (parsed.protocol !== 'http:') throw new LocalProviderSettingError('the local server address must use http');
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) throw new LocalProviderSettingError('the local server address must be a loopback address (127.0.0.1, ::1 or localhost)');
  if (parsed.username !== '' || parsed.password !== '') throw new LocalProviderSettingError('the local server address must not hold user information');
  return parsed.origin;
}

/** The `TextModel` of the model runtime for a local server, over the address the product's settings give: the settings keep their errors and their forms of address, the library gets the origin. */
export function createLocalTextModel(options: LocalTextModelOptions): TextModel {
  return createLocalModel({ ...options, baseUrl: originOf(options.baseUrl) });
}
