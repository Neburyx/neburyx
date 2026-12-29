import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { mutants } from './mutants.ts';
import { jobsOf, runMutants, select, shardOf } from './runner.ts';

// `pnpm test:authorization:mutants [--shard=i/n] [--jobs=n] [path or mutant]...`: exit 0 only when every mutant that was run is caught.

const TARGET_SECONDS = 60;
const say = (line: string) => process.stdout.write(`${line}\n`);
const interrupted = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => interrupted.abort(signal));

try {
  const given = (name: string) => {
    const [value, ...more] = process.argv.slice(2).filter((argument) => argument.startsWith(`--${name}=`)).map((argument) => argument.slice(name.length + 3));
    if (more.length > 0) throw new Error(`one --${name} is asked for at a time`);
    return value;
  };
  const shard = given('shard');
  const jobs = jobsOf(given('jobs'), availableParallelism());
  const selected = select(mutants, process.argv.slice(2).filter((argument) => !/^--(shard|jobs)=/.test(argument)));
  const dealt = shard === undefined ? selected : shardOf(selected, shard);
  if (shard !== undefined) say(`shard ${shard}: ${dealt.length} of ${selected.length} mutants`);
  const began = performance.now();
  const outcomes = await runMutants(dealt, {
    jobs,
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
  say(`\n${caught} of ${outcomes.length} mutants caught in ${Math.round(performance.now() - began) / 1000} s, ${jobs} at a time`);
  process.exitCode = caught === outcomes.length && outcomes.length > 0 ? 0 : 1;
} catch (error) {
  process.stderr.write(`${interrupted.signal.aborted ? 'interrupted' : error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = interrupted.signal.aborted ? 130 : 2;
}
