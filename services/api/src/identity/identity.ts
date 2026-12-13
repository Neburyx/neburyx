import type { MeResponse } from '@neburyx/contracts';

export type Identity = Omit<MeResponse, 'sources'>;

export type Deployment = Pick<Identity, 'edition' | 'identityMode'>;
