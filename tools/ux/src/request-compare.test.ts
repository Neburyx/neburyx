import { describe, expect, it } from 'vitest';
import { asked, sourceReadCounts, type Recorded } from './request-compare.ts';

const ONE = '0190f6a0-1111-7000-8000-000000000001';
const OTHER = '0190f6a0-2222-7000-8000-000000000002';
const read = (path: string, body = ''): Recorded => ({ method: body === '' ? 'GET' : 'POST', route: '/v1/route', path, body, kind: 'source read' });

describe('what two ways of doing one thing ask', () => {
  it('writes only the investigation of each way as one name, in the path and in the body', () => {
    expect(asked([read(`/v1/investigations/${ONE}/exports`, `{"investigationId":"${ONE}"}`)], ONE)).toEqual(asked([read(`/v1/investigations/${OTHER}/exports`, `{"investigationId":"${OTHER}"}`)], OTHER));
  });

  it('(canary) tells apart two reads of entities whose ids are UUIDs, in the path and in the body', () => {
    const investigation = '0190f6a0-9999-7000-8000-000000000009';
    expect(asked([read(`/v1/entities/s/t/${ONE}`)], investigation)).not.toEqual(asked([read(`/v1/entities/s/t/${OTHER}`)], investigation));
    expect(asked([read('/v1/graph/read-refs', `{"entities":[{"stableId":"${ONE}"}]}`)], investigation)).not.toEqual(asked([read('/v1/graph/read-refs', `{"entities":[{"stableId":"${OTHER}"}]}`)], investigation));
  });

  it('(canary) tells apart two reads that differ only in a parameter, and counts each read', () => {
    expect(asked([read('/v1/entities/s/t/1?mask=true')], ONE)).not.toEqual(asked([read('/v1/entities/s/t/1')], ONE));
    expect(sourceReadCounts([read('/a'), read('/b')])).toEqual({ 'GET /v1/route': 2 });
  });

  it('leaves draft writes out and refuses a comparison with no investigation named', () => {
    expect(asked([{ ...read('/v1/x'), kind: 'draft write' }], ONE)).toEqual([]);
    expect(() => asked([read('/v1/x')], '')).toThrow('NO_INVESTIGATION_ID');
  });
});
