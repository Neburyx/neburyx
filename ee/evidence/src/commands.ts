import type { ExtensionCommand } from '@neburyx/contracts';
import { runVerifyPackCommand, VERIFY_PACK_USAGE } from './verify-pack-command.js';

/** The command line commands of the evidence pack code; the enterprise extension carries them, and the command line runs them without a configuration or a database. */
export const evidenceCommands: readonly ExtensionCommand[] = [{ name: 'verify-pack', usage: VERIFY_PACK_USAGE, run: (args, _env, io) => runVerifyPackCommand(args, io) }];
