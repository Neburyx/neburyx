import { ExtensionRefusal, allowanceOf, rethrowRulesFailure, type ExtensionRequest } from '@neburyx/contracts';

/** What an item that waits for the person was made under, besides what it runs: their access on its source (`none` with no sign-in) as `allowanceOf` gives it, so that a grant elsewhere voids nothing, and which source that id names. It is part of what the item's signature covers. */
export interface ItemAccess {
  readonly policyVersion: string;
  readonly sourceIdentity: string;
}

/** The access of the request on a source now; it rejects, as the application does, when no decision can be made. */
export async function itemAccessOf(request: Pick<ExtensionRequest, 'policyVersion' | 'sourceIdentity'>, sourceId: string): Promise<ItemAccess> {
  const { policyVersion, sourceIdentity } = request;
  if (policyVersion === undefined || sourceIdentity === undefined) throw new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });
  return { policyVersion: allowanceOf(await policyVersion(sourceId)), sourceIdentity: sourceIdentity(sourceId) };
}

/** As `itemAccessOf`, for what a request seals as it answers rather than uses: with no decision to record, the item is bound to an access nobody has, so it is expired when it is sent back, and the answer it comes with is as it would be. A failure of the type rules is thrown. */
export function issuedAccessOf(request: Pick<ExtensionRequest, 'policyVersion' | 'sourceIdentity'>, sourceId: string): Promise<ItemAccess> {
  return itemAccessOf(request, sourceId).catch((error: unknown) => {
    rethrowRulesFailure(error);
    return { policyVersion: '', sourceIdentity: '' };
  });
}
