import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import neo4j, { type Driver } from 'neo4j-driver';

const run = promisify(execFile);

export interface Neo4jContainer {
  readonly uri: string;
  readonly password: string;
  readonly driver: Driver;
  stop(): Promise<void>;
}

async function waitUntilReady(driver: Driver, limitMs: number): Promise<void> {
  const until = Date.now() + limitMs;
  for (;;) {
    try {
      await driver.verifyConnectivity();
      return;
    } catch (error) {
      if (Date.now() > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

/** One Community container from a local image, on a loopback port of its own; it downloads nothing and is removed by `stop`. */
export async function startNeo4jContainer(image: string, limitMs: number): Promise<Neo4jContainer> {
  const password = randomBytes(12).toString('hex');
  const { stdout } = await run('docker', ['run', '-d', '--rm', '--pull=never', '-p', '127.0.0.1::7687', '-e', `NEO4J_AUTH=neo4j/${password}`, image]);
  const container = stdout.trim();
  let driver: Driver | undefined;
  const stop = async (): Promise<void> => {
    try {
      await driver?.close();
    } finally {
      await run('docker', ['rm', '-f', container]).catch(() => undefined);
    }
  };
  try {
    const { stdout: mapped } = await run('docker', ['port', container, '7687/tcp']);
    const uri = `bolt://127.0.0.1:${/:(\d+)\s*$/m.exec(mapped.trim())?.[1] ?? ''}`;
    driver = neo4j.driver(uri, neo4j.auth.basic('neo4j', password));
    await waitUntilReady(driver, limitMs);
    return { uri, password, driver, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
