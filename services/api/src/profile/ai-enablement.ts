import { AGENT_ENABLED_VARIABLE } from '@neburyx/contracts';

type Env = Readonly<Record<string, string | undefined>>;

/** What the start and the migrate command both say when the agent's switch is on in a build without the agent's code. */
export const AGENT_NOT_IN_BUILD_MESSAGE = `invalid configuration: ${AGENT_ENABLED_VARIABLE} is on but this build has no agent code`;

export interface AiEnablement {
  /** A provider key, or the file that holds one, is given. */
  readonly providerConfigured: boolean;
  readonly ask: boolean;
  readonly summary: boolean;
  readonly assistant: boolean;
}

export type AiEnablementRead = { readonly ok: true; readonly enablement: AiEnablement } | { readonly ok: false; readonly problems: readonly string[] };

/** An empty value counts as not given; any value other than `on` or `off` is a problem that names the variable and never repeats the value. */
function flagOf(value: string | undefined, name: string, problems: string[]): boolean {
  if (value === undefined || value === '' || value === 'on') return true;
  if (value === 'off') return false;
  problems.push(`${name} must be on or off`);
  return true;
}

/** The three on/off settings are read only when a provider is configured: with none, no AI feature starts and a bad value is ignored. */
export function readAiEnablement(env: Env): AiEnablementRead {
  const providerConfigured = [env['NEBURYX_ASK_API_KEY'], env['NEBURYX_ASK_API_KEY_FILE']].some((value) => value !== undefined && value !== '');
  if (!providerConfigured) return { ok: true, enablement: { providerConfigured, ask: true, summary: true, assistant: true } };
  const problems: string[] = [];
  const enablement = { providerConfigured, ask: flagOf(env['NEBURYX_ASK_ENABLED'], 'NEBURYX_ASK_ENABLED', problems), summary: flagOf(env['NEBURYX_SUMMARY_ENABLED'], 'NEBURYX_SUMMARY_ENABLED', problems), assistant: flagOf(env['NEBURYX_ASSISTANT_ENABLED'], 'NEBURYX_ASSISTANT_ENABLED', problems) };
  return problems.length > 0 ? { ok: false, problems } : { ok: true, enablement };
}

/** Whether the provider features want the extension: the old switch is on, or a provider is configured and Ask, the summary or the assistant is on. Where this is false and the agent loads the extension, the load is the agent's alone. */
export function providerFeaturesWanted(enablement: AiEnablement, oldSwitchOn: boolean): boolean {
  return oldSwitchOn || (enablement.providerConfigured && (enablement.ask || enablement.summary || enablement.assistant));
}

/** Whether the enterprise extension is loaded: the provider features want it, or the agent does (the build has the extension and `NEBURYX_AGENT_ENABLED` is not `off`). With the agent not wanted the answer is the provider features' alone. */
export function extensionWanted(enablement: AiEnablement, oldSwitchOn: boolean, agentWanted = false, evidenceWanted = false): boolean {
  return providerFeaturesWanted(enablement, oldSwitchOn) || agentWanted || evidenceWanted;
}

/** What the start says when an evidence setting is given in a build that has no evidence code. */
export const EVIDENCE_NOT_IN_BUILD_MESSAGE = 'invalid configuration: evidence packs are configured but this build has no evidence code';

/** Whether either of the two settings that turn evidence packs on is given (an empty value counts as not given). Whether they are good is for the evidence code to say, once loaded. */
export function evidenceSettingsPresent(env: Env): boolean {
  return [env['NEBURYX_EVIDENCE_SIGNING_KEY_FILE'], env['NEBURYX_EVIDENCE_STORE_DIR']].some((value) => value !== undefined && value !== '');
}
