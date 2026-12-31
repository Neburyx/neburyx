import type { AskRunner, AskRunScope, RequestGate } from '@neburyx/contracts';
import { keepingNewLimits } from '../mapping/limits-in-force.js';
import type { Principal } from '../seams/seams.js';
import { asWorkFor, type PersonNow } from '../seams/work-person.js';

function required<Member>(member: Member | undefined): Member {
  if (member === undefined) throw new Error('the gate of this work has lost a member');
  return member;
}

interface CurrentPerson {
  readonly person: PersonNow;
  readonly gateOf: (person: Principal) => RequestGate;
}

/**
 * The gate of work that outlives its request: every call, and every gate read a call starts, is made for the person as they are then, so a role or a grant changed since the request reaches the next read, and a person who can no
 * longer be read makes none. Each call is held to the saved limits as they are then too. `built` is the gate of the person who made the request, and says only which members there are.
 */
export function currentGate(built: RequestGate, { person, gateOf }: CurrentPerson): RequestGate {
  const { askRunner, readElements, readSourceElements, askSourceReadable, investigationReadable, investigationIdentity, investigationAnchor, askPatterns, askPatternFind, policyVersion, sourceReadable, mayReveal, sourceGranted, checkStored, policyMasks, hiddenTypesNow } = built;
  /** Calls one member of the gate of the person as they are now, with the reads it starts made for the person as they are at each. */
  const now = <Answer>(call: (gate: RequestGate) => Promise<Answer>): Promise<Answer> => keepingNewLimits(() => asWorkFor(person, async () => call(gateOf(await person()))));
  const runnerNow = <Answer>(scope: AskRunScope, call: (runner: AskRunner) => Promise<Answer>): Promise<Answer> => now((gate) => call(required(gate.askRunner)(scope)));
  const runnerOf =
    askRunner === undefined
      ? undefined
      : (scope: AskRunScope): AskRunner => {
          const { resume, searchNarrowed, searchableProperties, pageInForce } = askRunner(scope);
          return {
            run: (asked, options) => runnerNow(scope, (runner) => runner.run(asked, options)),
            ...(resume === undefined ? {} : { resume: (asked, options) => runnerNow(scope, (runner) => required(runner.resume)(asked, options)) }),
            ...(searchableProperties === undefined ? {} : { searchableProperties: () => runnerNow(scope, (runner) => required(runner.searchableProperties)()) }),
            ...(pageInForce === undefined ? {} : { pageInForce: () => runnerNow(scope, (runner) => required(runner.pageInForce)()) }),
            ...(searchNarrowed === undefined ? {} : { searchNarrowed: (asked, options) => runnerNow(scope, (runner) => required(runner.searchNarrowed)(asked, options)) }),
          };
        };
  return {
    ...(runnerOf === undefined ? {} : { askRunner: runnerOf }),
    ...(readElements === undefined ? {} : { readElements: (scope, refs) => now((gate) => required(gate.readElements)(scope, refs)) }),
    ...(readSourceElements === undefined ? {} : { readSourceElements: (scope, refs) => now((gate) => required(gate.readSourceElements)(scope, refs)) }),
    ...(askSourceReadable === undefined ? {} : { askSourceReadable: (sourceId) => now((gate) => required(gate.askSourceReadable)(sourceId)) }),
    ...(investigationReadable === undefined ? {} : { investigationReadable: (id, sourceId) => now((gate) => required(gate.investigationReadable)(id, sourceId)) }),
    ...(investigationIdentity === undefined ? {} : { investigationIdentity: (id, sourceId) => now((gate) => required(gate.investigationIdentity)(id, sourceId)) }),
    ...(investigationAnchor === undefined ? {} : { investigationAnchor: (id, sourceId) => now((gate) => required(gate.investigationAnchor)(id, sourceId)) }),
    ...(askPatterns === undefined ? {} : { askPatterns: (sourceId) => now((gate) => required(gate.askPatterns)(sourceId)) }),
    ...(askPatternFind === undefined ? {} : { askPatternFind: (sourceId, id) => now((gate) => required(gate.askPatternFind)(sourceId, id)) }),
    ...(policyVersion === undefined ? {} : { policyVersion: (sourceId) => now((gate) => required(gate.policyVersion)(sourceId)) }),
    ...(sourceReadable === undefined ? {} : { sourceReadable: (sourceId) => now((gate) => required(gate.sourceReadable)(sourceId)) }),
    ...(mayReveal === undefined ? {} : { mayReveal: (sourceId) => now((gate) => required(gate.mayReveal)(sourceId)) }),
    ...(sourceGranted === undefined ? {} : { sourceGranted: (sourceId) => now((gate) => required(gate.sourceGranted)(sourceId)) }),
    ...(checkStored === undefined ? {} : { checkStored: (scope, copies) => now((gate) => required(gate.checkStored)(scope, copies)) }),
    ...(policyMasks === undefined ? {} : { policyMasks: () => now((gate) => required(gate.policyMasks)()) }),
    ...(hiddenTypesNow === undefined ? {} : { hiddenTypesNow: (sourceId) => now((gate) => required(gate.hiddenTypesNow)(sourceId)) }),
  };
}
