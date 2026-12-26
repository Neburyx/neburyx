import { createHmac } from 'node:crypto';
import { allowanceOf, COMMUNITY_POLICY_VERSION, type AnswerTags, type PolicyDecision, type ResolvedPrincipal } from '@neburyx/contracts';
import type { SourceModel } from '../mapping/model.js';
import { restrictionKeyOf, restrictionOf } from '../mapping/narrow.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { savedAccessOf, type SavedAccess } from './saved-access.js';

/** What a signed-in person may see of one source, as the browser is told it: a text to compare, and whether what was read under it may be kept. */
export interface AccessMark {
  readonly access: string;
  /** False where a type is hidden from the person, whose page then keeps nothing of an investigation between two opens. */
  readonly reusable: boolean;
  /** What of the decision bears on the source itself, so a change of the grants on other sources leaves it: an input to a draft's basis, never sent. */
  readonly onSource: string;
  /** What a draft saved under this decision keeps, so that a later open can tell that less is shown: never sent. */
  readonly record: SavedAccess;
}

export interface AccessTags {
  /**
   * The mark of a decision on a source: the same text for the same person, decision, database and mapping, another for a change of any of them, and of a fixed length. It is made with a key, so it
   * cannot be used to check a guess of what is hidden. None for a refusal and none under the Community policy, whose one person's access never changes. A source that is no longer configured has
   * no database and no mapping to take in.
   */
  markOf(personId: string, decision: PolicyDecision, source: SourceModel | undefined): AccessMark | undefined;
  /**
   * What an answer, and a source of `/v1/me`, says of the decision it was made under (see `answerTagFields`): `decision` is that decision, undefined where none allowed the source, and `identity` is that of the configured
   * source, empty or undefined where there is none. A grant on another source leaves both texts as they are, and no text of one person or source says anything of another’s.
   */
  tagsOf(person: Pick<ResolvedPrincipal, 'id' | 'grantsVersion'>, sourceId: string, decision: PolicyDecision | undefined, identity: string | undefined): AnswerTags;
}

/** A mark as an answer that opens or reads an investigation carries it; nothing where there is none. */
export const markFields = (mark: AccessMark | undefined): { readonly access?: string; readonly reusable?: boolean } => (mark === undefined ? {} : { access: mark.access, reusable: mark.reusable });

/** The marks of one deployment: `key` is a secret it keeps across restarts, so that every copy of the application answers the same text. */
export function createAccessTags(key: Buffer): AccessTags {
  const textOf = (parts: readonly unknown[]): string => createHmac('sha256', key).update(JSON.stringify(parts)).digest('base64url');
  return {
    tagsOf(person, sourceId, decision, identity) {
      if (decision?.allowed === true && decision.policyVersion === COMMUNITY_POLICY_VERSION) return {};
      if (decision?.allowed !== true || identity === undefined || identity === '') return person.grantsVersion === undefined ? {} : { reusable: false };
      const restriction = restrictionOf(decision);
      return {
        allowanceTag: textOf(['source-allowance', person.id, sourceId, allowanceOf(decision.policyVersion), restrictionKeyOf(restriction)]),
        sourceTag: textOf(['source-identity', person.id, sourceId, identity]),
        reusable: restriction === undefined,
      };
    },
    markOf(personId, decision, source) {
      if (!decision.allowed || decision.policyVersion === COMMUNITY_POLICY_VERSION) return undefined;
      const restriction = restrictionOf(decision);
      const onSource = [personId, decision.maskSensitive, decision.mayReveal === true, restrictionKeyOf(restriction), source === undefined ? null : [identityHashOf(source), source.configHash]];
      const access = textOf([decision.policyVersion, ...onSource]);
      return { access, reusable: restriction === undefined, onSource: JSON.stringify(onSource), record: savedAccessOf(decision) };
    },
  };
}
