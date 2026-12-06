import type { LookupDestination, LookupDestinationsResponse, LookupPrepareResponse, LookupSendResponse } from '@neburyx/contracts';

/** Synthetic destinations of the frames: the labels and hosts are made up, on a reserved test domain. */
export const destination = (id: string, label: string, host: string, over: Partial<LookupDestination> = {}): LookupDestination => ({
  id,
  label,
  host,
  kind: 'registry',
  internalNetwork: false,
  entityTypes: ['Registrant'],
  parameterNames: ['name', 'country'],
  fieldsByType: [{ entityType: 'Registrant', parameterNames: ['name', 'country'] }],
  ...over,
});

export const REGISTRY = destination('registry', 'Synthetic registry lookup', 'lookup.example.test');
export const ADDRESS = destination('second', 'Synthetic address check', 'address.example.test');
export const COMPANY = destination('company', 'Synthetic company data', 'co.example.test', { internalNetwork: true });

export const configured = (...destinations: LookupDestination[]): LookupDestinationsResponse => ({ configured: true, destinations });
export const NOT_CONFIGURED: LookupDestinationsResponse = { configured: false, destinations: [] };

export const prepared = (chosen: LookupDestination = REGISTRY, approval = 'approval-1'): LookupPrepareResponse => ({
  approvalId: `id-${approval}`,
  approvalToken: `token-${approval}`,
  approvalMinutes: 15,
  destination: { id: chosen.id, label: chosen.label, host: chosen.host },
  subject: { label: 'Jordan Lee (synthetic)' },
  payload: [
    { parameter: 'name', value: 'Jordan Lee (synthetic)' },
    { parameter: 'country', value: 'US' },
  ],
  notSent: [],
});

export const found = (chosen: LookupDestination = REGISTRY): LookupSendResponse => ({
  outcome: 'found',
  destination: { id: chosen.id, label: chosen.label, host: chosen.host },
  retrievedAt: '2026-12-05T20:00:00.000Z',
  dispatched: 'yes',
  sizeBytes: 412,
  parameterNames: ['name', 'country'],
  items: [{ number: 1, of: 1, origin: 'external', provenance: { provider: chosen.label, retrievedAt: '2026-12-05T20:00:00.000Z' }, lines: [{ indent: 0, text: 'Registered: 2019' }], rows: [{ indent: 0, label: 'Registered', value: '2019' }], truncated: [] }],
});
