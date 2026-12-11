import { afterAll, describe, expect, it } from 'vitest';
import { MAX_EXPORT_AGGREGATES, MAX_EXPORT_ENTITIES, MAX_EXPORT_RELATIONSHIPS } from '../../../services/api/src/exports/limits.js';
import { measureCapture, viewAtTheLimits } from './testing/measure.js';
import { removeWebRoot } from './testing/rig.js';

afterAll(removeWebRoot);

/** The request deadline of the capture's reads: the 10 s of the exports' read path. */
const CAPTURE_DEADLINE_MS = 10_000;

describe('a capture at the three limits', () => {
  it('holds the three limits exactly', () => {
    const view = viewAtTheLimits();
    expect(view.entities).toHaveLength(MAX_EXPORT_ENTITIES);
    expect(view.edges).toHaveLength(MAX_EXPORT_RELATIONSHIPS);
    expect(view.aggregates.length + view.derived.length).toBe(MAX_EXPORT_AGGREGATES);
  });

  it('is accepted, ends before the deadline of its reads and passes verify-pack', async () => {
    const figures = await measureCapture();
    expect(figures.status).toBe(201);
    expect(figures.requestMs).toBeLessThan(CAPTURE_DEADLINE_MS);
    expect(figures.verifyExit).toBe(0);
    expect(figures.sourceReads).toBeGreaterThan(0);
  });
});
