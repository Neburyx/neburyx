import type { ExtensionCommand, ExtensionCommandDeployment, ExtensionCommandIo } from '@neburyx/contracts';

/** @public what every subcommand is given */
export interface AdminContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly io: ExtensionCommandIo;
  readonly deployment: ExtensionCommandDeployment;
}

export interface AdminSubcommand {
  readonly name: string;
  /** Without "neburyx admin". */
  readonly usage: string;
  /** Exits 0 when done, 1 when refused (one sentence on stderr) and 2 for wrong arguments (with its usage line). */
  readonly run: (args: readonly string[], context: AdminContext) => Promise<number>;
}

export function createAdminCommand(subcommands: readonly AdminSubcommand[]): ExtensionCommand {
  const usage = subcommands.map((subcommand) => `admin ${subcommand.usage}`).join('\n');
  return {
    name: 'admin',
    needsDeployment: true,
    usage,
    run: async (args, env, io, deployment) => {
      const [word, ...rest] = args;
      const subcommand = subcommands.find((candidate) => candidate.name === word);
      if (subcommand === undefined) {
        io.stderr.write(`usage:\n${usage.replaceAll(/^/gm, '  neburyx ')}\n`);
        return 2;
      }
      if (deployment === undefined) {
        io.stderr.write('this command works on an installation and none was opened\n');
        return 1;
      }
      return subcommand.run(rest, { env, io, deployment });
    },
  };
}
