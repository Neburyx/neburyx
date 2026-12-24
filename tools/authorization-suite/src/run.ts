import { fileURLToPath } from 'node:url';
import { mutants } from './mutants.ts';
import { runMutants, select } from './runner.ts';

// `pnpm test:authorization:mutants [path or mutant]...`: exit 0 only when every mutant that was run is caught.

const TARGET_SECONDS = 60;
const say = (line: string) => process.stdout.write(`${line}\n`);
const interrupted = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => interrupted.abort(signal));

try {
  const outcomes = await runMutants(select(mutants, process.argv.slice(2)), {
    repository: fileURLToPath(new URL('../../../', import.meta.url)),
    signal: interrupted.signal,
    log: say,
  });
  say('');
  for (const outcome of outcomes) {
    const took = outcome.seconds === undefined ? '' : `, ${outcome.seconds.toFixed(1)} s${outcome.seconds > TARGET_SECONDS ? ` (over the ${TARGET_SECONDS} s target)` : ''}`;
    say(`${outcome.status.toUpperCase().padEnd(8)} ${outcome.id}${took}`);
    for (const note of outcome.notes) say(`         ${note}`);
  }
  const caught = outcomes.filter((outcome) => outcome.status === 'caught').length;
  say(`\n${caught} of ${outcomes.length} mutants caught`);
  process.exitCode = caught === outcomes.length && outcomes.length > 0 ? 0 : 1;
} catch (error) {
  process.stderr.write(`${interrupted.signal.aborted ? 'interrupted' : (error as Error).message}\n`);
  process.exitCode = interrupted.signal.aborted ? 130 : 2;
}
