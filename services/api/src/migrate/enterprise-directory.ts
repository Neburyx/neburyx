import { checkAgentSettings, type ProfileExtension } from '@neburyx/contracts';
import { ConfigError } from '../config.js';
import { identityModeOf, SIGN_IN_NOT_IN_BUILD_MESSAGE } from '../identity/mode.js';
import type { MappingModel } from '../mapping/model.js';
import { AGENT_NOT_IN_BUILD_MESSAGE, evidenceSettingsPresent, extensionWanted, readAiEnablement } from '../profile/ai-enablement.js';
import { composeProfileExtensions } from '../profile/compose.js';
import { loadIdentityExtension, loadProfileExtension, type ExtensionLoader } from '../profile/extension.js';
import { decidePreviewSwitch, previewInputsOf } from '../profile/switch.js';

export type EnterpriseDirectory = { readonly ok: true; readonly directory: string | undefined } | { readonly ok: false; readonly refusal: string };

const refused = (...lines: readonly string[]): EnterpriseDirectory => ({ ok: false, refusal: lines.join('\n') });

/** The folder of enterprise migrations these settings need, so that `migrate` applies and a host command requires the same ones. */
export async function enterpriseDirectory(env: Readonly<Record<string, string | undefined>>, mapping: MappingModel, loader: ExtensionLoader | undefined): Promise<EnterpriseDirectory> {
  const identityMode = identityModeOf(mapping);
  const loadIdentity = loader?.loadIdentity;
  if (identityMode !== 'none' && loadIdentity === undefined) return refused(SIGN_IN_NOT_IN_BUILD_MESSAGE);

  let decision;
  try {
    decision = decidePreviewSwitch(previewInputsOf(env, mapping));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return refused(error.message);
  }
  if (decision.state === 'refused') return refused(decision.message);

  const agentSettings = checkAgentSettings(env);
  if (!agentSettings.ok) return refused(...agentSettings.problems.map((problem) => `invalid configuration: ${problem}`));
  const enabling = readAiEnablement(env);
  if (!enabling.ok) return refused(...enabling.problems.map((problem) => `invalid configuration: ${problem}`));
  if (agentSettings.agent === 'on' && loader === undefined) return refused(AGENT_NOT_IN_BUILD_MESSAGE);

  // the one load decision of the start: the agent's migrations run wherever the agent would be composed
  const agentWanted = agentSettings.agent !== 'off' && loader !== undefined;
  const mounted: ProfileExtension[] = [];
  if (extensionWanted(enabling.enablement, decision.state === 'on', agentWanted, evidenceSettingsPresent(env))) {
    const loaded = await loadProfileExtension(loader);
    if (!loaded.ok) return refused(loaded.message);
    mounted.push(loaded.extension);
  }
  if (identityMode !== 'none' && loadIdentity !== undefined) {
    // only its migrations are wanted here: it is asked for no person
    const loaded = await loadIdentityExtension({ loadIdentity });
    if (!loaded.ok) return refused(loaded.message);
    mounted.push(loaded.extension);
  }
  return { ok: true, directory: composeProfileExtensions(mounted).migrationsDirectory };
}
