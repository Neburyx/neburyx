import type { AnalysisRoles } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { analysisOffer } from './analysis-offer.js';

const NONE: AnalysisRoles = { actors: [], identifiers: [], relationships: [], intermediaries: [] };
const SHAPES = [
  { name: 'first shape', party: 'node_a', ident: 'node_i', link: 'node_m', rel: 'MOVES', legs: ['SENDS', 'RECEIVES'] as const },
  { name: 'second shape', party: 'unit_p', ident: 'unit_i', link: 'unit_x', rel: 'PASSES', legs: ['GIVES', 'TAKES'] as const },
];

describe.each(SHAPES)('which analysis tools a source is offered, $name', (n) => {
  const timedRelationship = { type: n.rel, valueProperty: 'qty', hasTime: true };
  const untimedRelationship = { type: n.rel, valueProperty: 'qty', hasTime: false };
  const intermediary = (over: Record<string, unknown>) => ({ entityType: n.link, firstLeg: n.legs[0], secondLeg: n.legs[1], hasTime: true, valueProperty: 'qty', ...over });

  it('offers only the shape tools when the mapping declares no role, and when the roles are not given', () => {
    const shape = { find_cycles: true, rank_and_group: true, flow_summary: false, shared_identifiers: false };
    expect(analysisOffer(NONE)).toEqual(shape);
    expect(analysisOffer(undefined)).toEqual(shape);
  });

  it('offers flow_summary only for a value link that has a time, and not for one with no time', () => {
    expect(analysisOffer({ ...NONE, relationships: [untimedRelationship] }).flow_summary).toBe(false);
    expect(analysisOffer({ ...NONE, relationships: [untimedRelationship, timedRelationship] }).flow_summary).toBe(true);
  });

  it('counts an intermediary that has a time whether or not the mapping names an amount property, because the projection gives its complete link the value role either way, and no untimed one', () => {
    expect(analysisOffer({ ...NONE, intermediaries: [intermediary({})] }).flow_summary).toBe(true);
    expect(analysisOffer({ ...NONE, intermediaries: [intermediary({ hasTime: false })] }).flow_summary).toBe(false);
    expect(analysisOffer({ ...NONE, intermediaries: [intermediary({ valueProperty: undefined })] }).flow_summary).toBe(true);
    expect(analysisOffer({ ...NONE, intermediaries: [intermediary({ valueProperty: undefined, hasTime: false })] }).flow_summary).toBe(false);
  });

  it('offers shared_identifiers only when there is both an identifier type and an actor type, whether or not the identifier names a value property', () => {
    expect(analysisOffer({ ...NONE, identifiers: [{ entityType: n.ident }] }).shared_identifiers).toBe(false);
    expect(analysisOffer({ ...NONE, actors: [n.party] }).shared_identifiers).toBe(false);
    expect(analysisOffer({ ...NONE, actors: [n.party], identifiers: [{ entityType: n.ident }] }).shared_identifiers).toBe(true);
    expect(analysisOffer({ ...NONE, actors: [n.party], identifiers: [{ entityType: n.ident, valueProperty: 'num', valueClass: 'phone' }] }).shared_identifiers).toBe(true);
  });

  it('decides from the roles of each source it is given, so two sources get their own offers', () => {
    const first = analysisOffer({ ...NONE, relationships: [timedRelationship] });
    const second = analysisOffer({ ...NONE, actors: [n.party], identifiers: [{ entityType: n.ident }] });
    expect([first.flow_summary, first.shared_identifiers, second.flow_summary, second.shared_identifiers]).toEqual([true, false, false, true]);
  });
});
