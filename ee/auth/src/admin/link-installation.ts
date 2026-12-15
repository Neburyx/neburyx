import type { ExtensionCommandDeployment } from '@neburyx/contracts';
import { readTotpKey } from '../authenticator/totp-key.js';

/** What a command that makes a sign-in link needs of the installation, or why no link made here could be used. `links` names them, as in "invites". */
export function linkInstallationOf(deployment: ExtensionCommandDeployment, env: Readonly<Record<string, string | undefined>>, links: string): { readonly publicOrigin: string; readonly totpKey: Buffer } | { readonly refusal: string } {
  if (deployment.identityMode !== 'user_based') return { refusal: `${links} are for user-based sign-in: set auth.mode to user_based` };
  const { publicOrigin, totpKeyEnv } = deployment.signIn ?? {};
  if (publicOrigin === undefined) return { refusal: 'server.public_url is not set or not allowed, so no link can be made' };
  const totpKey = totpKeyEnv === undefined ? undefined : readTotpKey(totpKeyEnv, env);
  if (totpKey === undefined) return { refusal: 'the variable auth.totp_key_env names must hold 32 bytes in base64' };
  return { publicOrigin, totpKey };
}
