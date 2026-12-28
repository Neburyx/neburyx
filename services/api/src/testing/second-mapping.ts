import { parseMapping } from '../mapping/load.js';
import { baseSource, fileOf } from './mapping.js';

/** A mapping of no pack, with what a pack may not use: a label unlike its type, a relationship between two of one type, a relationship with no ID, a derived rule and a built-in definition. */
export const SECOND_MAPPING = parseMapping(
  fileOf(
    baseSource({
      id: 'invented',
      entities: [
        { type: 'sprocket', label: 'Cog', stable_id: 'cogCode', search: ['cogCode', 'alias'], reference: ['lotRef'], filterable: ['grade'], pii: ['fitter'] },
        { type: 'flange', label: 'Rim', stable_id: 'rimCode', search: ['rimCode'] },
        { type: 'grommet', label: 'Washer', stable_id: 'washerCode', search: ['washerCode'] },
      ],
      relationships: [
        { type: 'MESHES_WITH', from: 'sprocket', to: 'sprocket', stable_id: 'meshRef', evidence: ['slipRef'], observed_at: 'meshedAt' },
        { type: 'SEATED_ON', from: 'sprocket', to: 'flange', stable_id: 'seatRef' },
        { type: 'SEALED_BY', from: 'flange', to: 'grommet' },
      ],
      derived: [{ id: 'shared-rim', from: 'sprocket', to: 'sprocket', via: ['SEATED_ON', 'flange', 'SEATED_ON'], rule_version: 1 }],
      patterns: [
        { id: 'shared-rims', name: 'Shared fittings', template: 'shared-attribute', bind: { anchor: 'sprocket', attribute: 'flange', via: 'SEATED_ON' } },
        { id: 'meshed', name: 'Meshed parts', template: 'linked-entities', bind: { anchor: 'sprocket', target: 'sprocket', via: 'MESHES_WITH' } },
      ],
    }),
  ),
  'neburyx.yaml',
);
