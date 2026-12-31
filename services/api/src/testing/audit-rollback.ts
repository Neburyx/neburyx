import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The migrations the rollback script of `docs/audit-storage.md` takes out of the history. */
export const ROLLED_BACK_MIGRATIONS: readonly string[] = ['0035-audit-partitions', '0036-audit-append', '0037-audit-direct-insert-closed', '0038-audit-create-partition', '0040-audit-retention', '0042-title-source-and-saved-access', '0043-replayed-refusals', '0047-export-references', '0049-view-name-generated', '0050-recorded-type-rules', '0052-settings', '0053-account-version'];

/** The migrations of the AI extension the script takes out of its history, so that the next migrate applies them again. */
export const ROLLED_BACK_EE_MIGRATIONS: readonly string[] = ['0046-agent-run-check-cause', '0048-agent-run-hidden-types', '0051-source-limits', '0054-assistant-thread-retention', '0055-team-names'];

/** The one SQL block of `docs/audit-storage.md`: the script an operator runs to go back to the release before. */
export function auditRollbackScript(): string {
  const document = readFileSync(fileURLToPath(new URL('../../../../docs/audit-storage.md', import.meta.url)), 'utf8');
  const blocks = [...document.matchAll(/```sql\n([\s\S]*?)```/gu)].map((match) => match[1] ?? '');
  if (blocks.length !== 1) throw new Error('docs/audit-storage.md must hold exactly one SQL block');
  return blocks[0] ?? '';
}

/** The command the install guide gives for running that script in the Compose install, as it is written there. */
export function auditRollbackCommand(): string {
  const guide = readFileSync(fileURLToPath(new URL('../../../../docs/install.md', import.meta.url)), 'utf8');
  const commands = [...guide.matchAll(/```bash\n\s*(.+< audit-rollback\.sql)\n\s*```/gu)].map((match) => match[1] ?? '');
  if (commands.length !== 1) throw new Error('docs/install.md must give exactly one command that runs audit-rollback.sql');
  return commands[0] ?? '';
}
