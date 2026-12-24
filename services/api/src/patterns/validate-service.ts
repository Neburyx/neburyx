import type { PatternValidateResponse } from '@neburyx/contracts';
import type { SourceAccess } from '../investigations/source-access.js';
import type { Principal } from '../seams/seams.js';
import { validatePattern } from './validate.js';
import { typesNamedBy } from './named-types.js';

const PATTERN_VALIDATE_AUDIT_ACTION = 'pattern.validate';

export interface PatternValidateCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  readonly definition: unknown;
  readonly mask: boolean;
}

export interface PatternValidateService {
  validate(call: PatternValidateCall): Promise<PatternValidateResponse>;
}

/** Whether a pattern is acceptable for a source: it answers from the mapping and the definition alone, never from the source, so it reads nothing. A source the person may not read answers as a missing one. */
export function createPatternValidateService(deps: { readonly access: SourceAccess }): PatternValidateService {
  return {
    async validate(call) {
      const asked = { traceId: call.traceId, principal: call.principal, sourceId: call.sourceId, auditAction: PATTERN_VALIDATE_AUDIT_ACTION };
      const { view, masksValues } = await deps.access.requireView({ ...asked, rate: 'count' });
      await deps.access.noteHidden(asked, view, typesNamedBy(call.definition));
      const problems = validatePattern(call.definition, view.source, { mask: masksValues(call.mask) });
      return problems.length === 0 ? { status: 'ok' } : { status: 'invalid', problems };
    },
  };
}
