import { BUILD_FIRST } from './build-first.js';
import { commandCheck } from './command-check.js';
import { neutralityCheck } from './neutrality.js';
import { demoInstallCheck } from './demo-install.js';
import { fuzzRealServerCheck, supernodeSuiteCheck } from './supernode.js';
import { askPreviewCatalogue } from './ask-preview.js';
import { enterpriseCatalogue } from './enterprise.js';
import type { Feature, Gate } from './args.js';
import type { Check } from './types.js';

function fuzzCheck(repoRoot: string): Check {
  return commandCheck({
    id: 'fuzz',
    name: 'Input fuzz and cursor-tamper suite',
    requests: [
      { ...BUILD_FIRST, cwd: repoRoot },
      { command: 'pnpm', args: ['--filter', '@neburyx/api', 'exec', 'vitest', 'run', 'src/fuzz'], cwd: repoRoot },
    ],
    expectsTests: true,
  });
}

export const CHECK_IDS = ['fuzz', 'neutrality', 'supernode-suite', 'fuzz-real-server', 'demo-install'] as const;

export function releaseCatalogue(repoRoot: string, image?: string): readonly Check[] {
  return [fuzzCheck(repoRoot), neutralityCheck(), supernodeSuiteCheck(), fuzzRealServerCheck(repoRoot), demoInstallCheck(image === undefined ? {} : { image })];
}

export function catalogueFor(gate: Gate, repoRoot: string, image?: string, cut: readonly Feature[] = []): readonly Check[] {
  switch (gate) {
    case 'v0.1':
      return releaseCatalogue(repoRoot, image);
    case 'ask-preview':
      return askPreviewCatalogue(undefined, undefined, cut);
    case 'enterprise':
      return enterpriseCatalogue();
  }
}
