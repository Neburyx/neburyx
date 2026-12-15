import type { MeResponse } from '@neburyx/contracts';

export type Identity = Omit<MeResponse, 'sources' | 'capabilities'>;

export type Deployment = Pick<Identity, 'edition' | 'identityMode'>;
