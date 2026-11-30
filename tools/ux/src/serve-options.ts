import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sourceProfileSchema } from '@neburyx/contracts';
import type { SupportServerOptions } from './support-server.ts';

/** The modes `serve.ts` starts a support server in: the banking source alone, with the claims and the refused source beside it, or the insurance pack's own source alone. */
export type ServeMode = '' | 'two-sources' | 'insurance';

/** The source the fourth support server lists, with the insurance pack's whole profile. */
export const INSURANCE_SOURCE = 'insurance-demo';

/** What the support server of a mode serves from the built web folder, read from the committed fixtures. */
export function serveOptions(folder: string, mode: ServeMode): SupportServerOptions {
  if (mode === 'insurance') {
    const insurance = sourceProfileSchema.parse(JSON.parse(readFileSync(new URL('../fixtures/profile-insurance.json', import.meta.url), 'utf8')));
    return { root: resolve(folder), profile: { ...insurance, sourceId: INSURANCE_SOURCE } };
  }
  const profile = sourceProfileSchema.parse(JSON.parse(readFileSync(new URL('../fixtures/profile.json', import.meta.url), 'utf8')));
  const insurancePresets: unknown = JSON.parse(readFileSync(new URL('../fixtures/presets-insurance.json', import.meta.url), 'utf8'));
  if (!Array.isArray(insurancePresets)) throw new Error('PRESETS_NOT_A_LIST');
  const [firstType] = profile.entityTypes;
  const claimsTypes = firstType === undefined ? [] : ['claimant', 'address', 'claim'].map((type) => ({ ...firstType, type, label: type, displayName: type }));
  const claimsProfile = { ...profile, sourceId: 'claims-demo', presets: insurancePresets, entityTypes: [...profile.entityTypes, ...claimsTypes] };
  const twoSources = mode === 'two-sources';
  const otherProfiles = twoSources ? [claimsProfile, { ...profile, sourceId: 'restricted-demo' }] : [];
  return { root: resolve(folder), profile, otherProfiles, ...(twoSources ? { refusedSources: ['restricted-demo'] } : {}) };
}
