import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import { rigStores, startRig } from '../testing/investigation-rig.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { startPostgres } from '../testing/postgres.js';
import { webRoot } from '../testing/start-api.js';

const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');

afterAll(async () => {
  await Promise.all(rigStores.map((store) => store.close()));
  rmSync(webRoot, { recursive: true, force: true });
});

describe('the local person once the database is gone', () => {
  it('is still the one of a request, so a route that reads no store goes on answering', async () => {
    const postgres = await startPostgres();
    let stopped = false;
    try {
      const rig = await startRig(postgres, mapping);
      await postgres.stop();
      stopped = true;
      expect((await rig.get('/v1/me/preferences')).statusCode).toBe(500);
      expect((await rig.get('/v1/sources/demo/profile')).statusCode).toBe(200);
      await rig.app.close();
    } finally {
      if (!stopped) await postgres.stop();
    }
  });
});
