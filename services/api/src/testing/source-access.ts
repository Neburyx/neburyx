import { AppError } from '../errors.js';
import { sourceViewOf } from '../gate/source-view.js';
import { createSourceAccess, type SourceAccess } from '../investigations/source-access.js';
import type { MappingModel } from '../mapping/model.js';
import { communitySeams } from '../seams/community-seams.js';

export function communityAccess(mapping: MappingModel) {
  const { policy, audit } = communitySeams();
  return createSourceAccess({ durableAudit: audit, mapping, seams: { policy, audit }, logger: { warn: () => undefined } });
}

/** The views of a person nothing is hidden from, for a test whose stubs need no decision. */
export function wholeViewsOf(mapping: MappingModel): Pick<SourceAccess, 'requireView'> {
  return {
    requireView: ({ sourceId }) => {
      const source = mapping.sources.find((candidate) => candidate.id === sourceId);
      return source === undefined ? Promise.reject(new AppError('NOT_FOUND')) : Promise.resolve({ policyVersion: 'none', view: sourceViewOf(source, undefined), masksValues: (asked) => asked });
    },
  };
}
