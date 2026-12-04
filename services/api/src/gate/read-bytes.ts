import { MAX_HOPS_CEILING } from '../mapping/budgets.js';
import { EVIDENCE_NODES_PER_MATCH } from './templates/shared-attribute-statement.js';

/** The most nodes and relationships one result of a read returns: a shared-attribute match (the match, the shared nodes it shows and the relationship of each side to each) or a path of the most hops. */
export const ELEMENTS_PER_RESULT = Math.max(3 * EVIDENCE_NODES_PER_MATCH + 1, 2 * MAX_HOPS_CEILING + 1);

/**
 * The bytes of a result that hold no value of the source, by where they are: around one property (its key's quotes, class, mask flag and label), around one node or relationship, around a cursor (its signature and
 * binding), and around a page (counts, notices, warnings and drop tallies). The per-read figure of the mapping guide adds them to the values it counts.
 */
// PLACEHOLDER-UNTIL-MEASURED
export const READ_ENVELOPE_BYTES = { property: 128, element: 2048, cursor: 1024, page: 16_384 } as const;
