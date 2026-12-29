import { afterAll, describe, expect, it, vi } from 'vitest';
import { percentile, writeMeasureRecord } from '../testing/burst-measure.js';
import { useInstallations, type Sent } from '../testing/installation.js';

/**
 * Measures what reading the person once more before an answer is released adds to a search and to an expansion, over the product's own sign-in, sessions and role policy on Postgres. The same requests are sent in alternating
 * blocks, with the read as it is and with it answered from what the request arrived with, one request at a time. The source is synthetic and answers at once, which makes the read a larger share of a request than it is over a
 * network; a database across a network and many requests at once would make the read itself slower than here.
 * Run only when a record folder is named; nothing is asserted about the figures.
 */
const looks = vi.hoisted(() => ({ read: true, milliseconds: [] as number[] }));
vi.mock('./request-principal.js', async (actual) => {
  const real = await actual<typeof import('./request-principal.js')>();
  return {
    ...real,
    personAgainOf: (...args: Parameters<typeof real.personAgainOf>) => {
      const again = real.personAgainOf(...args);
      if (again === undefined) return undefined;
      return async (request: Parameters<typeof again>[0]) => {
        if (!looks.read) return real.resolvedPrincipalOf(request);
        const at = performance.now();
        const person = await again(request);
        looks.milliseconds.push(performance.now() - at);
        return person;
      };
    },
  };
});

const WARM_UP = 200;
const BLOCKS = 20;
const BLOCK = 100;

const folder = process.env['NEBURYX_MEASURE_RECORD_DIR'];
const figures: Record<string, unknown> = {};
const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

afterAll(() => {
  if (folder !== undefined && folder !== '') writeMeasureRecord(folder, 'release-look-measure.json', figures);
});

const rounded = (value: number): number => Math.round(value * 1000) / 1000;
const summary = (values: readonly number[]) => ({ count: values.length, p50: rounded(percentile(values, 0.5)), p95: rounded(percentile(values, 0.95)), mean: rounded(values.reduce((sum, value) => sum + value, 0) / values.length) });

describe.skipIf(folder === undefined || folder === '')('what reading the person before release adds', () => {
  it('is measured on a search and on an expansion', async () => {
    const installation = await install('user_based');
    const person = await installation.signIn(installation.people.first);
    const requests: Readonly<Record<string, Sent>> = {
      search: { method: 'POST', url: '/v1/search/entities', payload: { sourceId: 'demo', text: 'W-1' } },
      expand: { method: 'POST', url: '/v1/graph/expand', payload: { sourceId: 'demo', ref: { entityType: 'widget', stableId: 'W-1' }, neighborTypes: ['gizmo'] } },
    };
    for (const [name, sent] of Object.entries(requests)) {
      const timed = async (): Promise<number> => {
        const at = performance.now();
        const answer = await installation.call(person, sent);
        const taken = performance.now() - at;
        expect(answer.statusCode, answer.body).toBe(200);
        return taken;
      };
      for (let index = 0; index < WARM_UP; index += 1) await timed();
      const latencies = { read: [] as number[], notRead: [] as number[] };
      looks.milliseconds.length = 0;
      for (let block = 0; block < BLOCKS; block += 1) {
        // the order within each pair of blocks turns round, so that neither always runs second
        for (const read of block % 2 === 0 ? [true, false] : [false, true]) {
          looks.read = read;
          for (let index = 0; index < BLOCK; index += 1) latencies[read ? 'read' : 'notRead'].push(await timed());
        }
      }
      looks.read = true;
      const read = summary(latencies.read);
      const notRead = summary(latencies.notRead);
      figures[name] = { requestsEachWay: BLOCKS * BLOCK, looksPerRequest: looks.milliseconds.length / latencies.read.length, lookMilliseconds: summary(looks.milliseconds), withTheRead: read, withoutIt: notRead, addedMilliseconds: { p50: rounded(read.p50 - notRead.p50), p95: rounded(read.p95 - notRead.p95), mean: rounded(read.mean - notRead.mean) } };
    }
    process.stdout.write(`\n${JSON.stringify(figures, null, 2)}\n`);
  }, 600_000);
});
