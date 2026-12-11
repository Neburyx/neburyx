import { it } from 'vitest';
import { measureCapture } from './testing/measure.js';

it('prints the capture at the limits', async () => {
  const runs = [await measureCapture(), await measureCapture(), await measureCapture()];
  const line = (label: string, pick: (run: (typeof runs)[number]) => number): string => `| ${label} | ${runs.map((run) => pick(run).toFixed(1)).join(' | ')} |`;
  const first = runs[0];
  process.stdout.write(
    [
      '',
      `machine: ${first?.machine ?? ''}`,
      `source: a scripted source (no network); the reads through the gate and the build of the zip are one figure`,
      `counts in the manifest: ${JSON.stringify(first?.counts)}`,
      `source reads through the gate: ${String(first?.sourceReads)}; zip: ${String(first?.zipBytes)} bytes; files: ${JSON.stringify(first?.fileBytes)}`,
      '| stage (ms) | run 1 | run 2 | run 3 |',
      '|---|---|---|---|',
      line('whole request', (run) => run.requestMs),
      line('signature', (run) => run.signatureMs),
      line('store append', (run) => run.storeMs),
      line('audit write', (run) => run.auditMs),
      line('verify-pack', (run) => run.verifyMs),
      '',
    ].join('\n'),
  );
});
