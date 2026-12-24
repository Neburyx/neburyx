import type { PatternPreviewResponse } from '@neburyx/contracts';
import type { SourceAccess } from '../investigations/source-access.js';
import { previewOrProblems } from './preview.js';
import type { PatternValidateCall } from './validate-service.js';
import { typesNamedBy } from './named-types.js';

const PATTERN_PREVIEW_AUDIT_ACTION = 'pattern.preview';

export interface PatternPreviewService {
  preview(call: PatternValidateCall): Promise<PatternPreviewResponse>;
}

/** What a pattern will read, in words: it answers from the mapping and the definition alone, never from the source, so it reads nothing. A source the person may not read answers as a missing one, and a call counts against the source's rate as the validation does. */
export function createPatternPreviewService(deps: { readonly access: SourceAccess }): PatternPreviewService {
  return {
    async preview(call) {
      const asked = { traceId: call.traceId, principal: call.principal, sourceId: call.sourceId, auditAction: PATTERN_PREVIEW_AUDIT_ACTION };
      const { view, masksValues } = await deps.access.requireView({ ...asked, rate: 'count' });
      await deps.access.noteHidden(asked, view, typesNamedBy(call.definition));
      return previewOrProblems(call.definition, view.source, { mask: masksValues(call.mask) });
    },
  };
}
