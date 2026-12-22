import type { ExtensionRequest } from '@neburyx/contracts';

/** Whether a stored record is held back from this person: the policy masks what they read and the record was not made masked. A host that cannot say holds it back. */
export const withheldByPolicy = async (request: Pick<ExtensionRequest, 'policyMasks'>, madeMasked: boolean): Promise<boolean> => !madeMasked && ((await request.policyMasks?.()) ?? true);
