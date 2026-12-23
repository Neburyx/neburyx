import { totalConditions } from './conditions.js';
import { BUILDER_COPY, DIRECTION_TEXT, EDITOR_COPY, chainMasked, chainProblems, chainTitle, sourceProblems } from './copy.js';
import { ARROW, extensionTags } from '../copy.js';
import type { Draft } from './model.js';
import { isComplete } from './model.js';

interface Props {
  readonly draft: Draft;
  readonly nameOf: (type: string | undefined) => string;
  /** Whether the source has checked this very pattern and finds the mapping able to follow it. */
  readonly valid: boolean;
  /** How many parts of the draft the mapping does not follow, and in which steps: they are marked and Preview is off. */
  readonly problems: number;
  readonly brokenSteps: ReadonlySet<number>;
  /** How many problems the source found with the pattern as it stands. */
  readonly sourceProblems: number;
  /** Set when every one of them is a condition on a masked property: whether a policy holds the mask on. */
  readonly masked?: { readonly locked: boolean } | undefined;
  /** How many steps the source allows. */
  readonly stepLimit: number;
}

/** The chain on top of the editor, always in view: the start type, then each step as its relationship types and the type it arrives at, and the source's word when it has checked the pattern. */
export function ChainSummary({ draft, nameOf, valid, problems, brokenSteps, sourceProblems: found, masked, stepLimit }: Props) {
  return (
    <div className="pattern-chain">
      <p className="pattern-chain-title">{chainTitle(draft.steps.length, stepLimit, totalConditions(draft.steps))}</p>
      {draft.anchorType === undefined ? null : (
        <div className="pattern-path" role="group" aria-label={BUILDER_COPY.path}>
          <span className="pattern-chip pattern-chip-node">{nameOf(draft.anchorType)}</span>
          {draft.steps.map((step, index) => {
            const arrow = step.direction === undefined ? '→' : ARROW[step.direction];
            return (
              <span className="pattern-path-step" key={index} role="group" aria-label={step.direction === undefined ? `Step ${index + 1}` : `${DIRECTION_TEXT[step.direction]}: ${step.relationshipTypes.join(' or ')}`}>
                <span className="pattern-arrow" aria-hidden="true">
                  {arrow}
                </span>
                <span className="pattern-chip pattern-chip-rel">{step.relationshipTypes.length === 0 ? '…' : step.relationshipTypes.join(' / ')}</span>
                <span className="pattern-arrow" aria-hidden="true">
                  {arrow}
                </span>
                <span className="pattern-chip pattern-chip-node" data-complete={isComplete(step) ? 'true' : undefined} data-broken={brokenSteps.has(index) ? 'true' : undefined}>
                  {step.arrivesAt === undefined ? '…' : nameOf(step.arrivesAt)}
                </span>
                {extensionTags(step).map((note) => (
                  <span className="pattern-chip pattern-chip-node" data-broken={brokenSteps.has(index) ? 'true' : undefined} key={note}>
                    {note}
                  </span>
                ))}
              </span>
            );
          })}
        </div>
      )}
      {draft.steps.length === 0 && draft.anchorType !== undefined ? <p className="pattern-chain-note">{EDITOR_COPY.addStepToContinue}</p> : null}
      {problems > 0 ? (
        <p className="pattern-chain-note" role="status" data-tone="bad">
          <span aria-hidden="true">! </span>
          {chainProblems(problems)}
        </p>
      ) : null}
      {problems === 0 && found > 0 ? (
        <p className="pattern-chain-note" role="status" data-tone="bad">
          <span aria-hidden="true">! </span>
          {masked === undefined ? sourceProblems(found) : chainMasked(found, masked.locked)}
        </p>
      ) : null}
      {valid ? (
        <p className="pattern-chain-note" role="status" data-tone="good">
          <span aria-hidden="true">✓ </span>
          {EDITOR_COPY.canFollow}
        </p>
      ) : null}
    </div>
  );
}
