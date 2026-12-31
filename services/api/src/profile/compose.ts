import type { AuditSink, ConfigureOutcome, ConfigureWarning, ExtensionCommand, ExtensionTaskContext, MountedStores, ProfileExtension } from '@neburyx/contracts';

/** The members that hold one value for the whole application: each is taken from the one member that defines it. */
const SINGLE_VALUED = ['migrationsDirectory', 'askClassifier', 'caseSummarizer', 'askFolder', 'aiAvailability', 'aiDataFacts', 'aiConnectionProbes', 'hasSavedCheckedList', 'evidencePacks', 'principalResolver', 'sourceAccessTotals', 'userDirectory', 'userInvites', 'accountChanges', 'consoleTeams', 'sourceLimits', 'directoryAccountKind', 'personGrants', 'requestGuard', 'policyProvider'] as const;

/**
 * Makes one extension of several, for the one slot the application has. Every `attach` hook is called on each member; `configure` runs in order and gathers every problem and warning; `openStores` opens each member's stores and the result closes and stops them all; the route groups and sign-in routes are read from each member when they are read, because a member fills them in after `configure` and `openStores`; each single-valued member comes from the one extension that defines it, and two that define the same one differently are refused.
 */
export function composeProfileExtensions(members: readonly ProfileExtension[]): ProfileExtension {
  const holders = new Map<string, ProfileExtension>();
  const composed: Record<string, unknown> = {};
  for (const key of SINGLE_VALUED) {
    for (const member of members) {
      const value = member[key];
      if (value === undefined) continue;
      const earlier = holders.get(key);
      if (earlier !== undefined && earlier[key] !== value) throw new Error(`extension '${member.name}' defines '${key}', which extension '${earlier.name}' already defines`);
      if (earlier === undefined) {
        holders.set(key, member);
        composed[key] = value;
      }
    }
  }

  const commands: ExtensionCommand[] = members.flatMap((member) => member.commands ?? []);
  const attach = <T>(pick: (member: ProfileExtension) => ((value: T) => void) | undefined): ((value: T) => void) | undefined => {
    const hooks = members.map(pick).filter((hook): hook is (value: T) => void => hook !== undefined);
    return hooks.length === 0 ? undefined : (value) => hooks.forEach((hook) => hook(value));
  };
  const taskMakers = members.filter((member) => member.maintenanceTasks !== undefined);
  const configures = members.filter((member) => member.configure !== undefined);
  const openers = members.filter((member) => member.openStores !== undefined);

  const attachLogger = attach((member) => member.attachLogger);
  const attachAudit = attach<AuditSink>((member) => member.attachAudit);
  const attachDurableAudit = attach<AuditSink>((member) => member.attachDurableAudit);
  const attachRecordQueue = attach((member) => member.attachRecordQueue);

  const extension: ProfileExtension = {
    ...(composed as Partial<ProfileExtension>),
    name: members.map((member) => member.name).join('+'),
    get routeGroups() {
      return members.flatMap((member) => member.routeGroups);
    },
    // two members that declare the same route are refused when the application is built
    get signInRoutes() {
      return members.flatMap((member) => member.signInRoutes ?? []);
    },
    ...(commands.length === 0 ? {} : { commands }),
    ...(taskMakers.length === 0 ? {} : { maintenanceTasks: (context: ExtensionTaskContext) => taskMakers.flatMap((member) => member.maintenanceTasks?.(context) ?? []) }),
    ...(attachLogger === undefined ? {} : { attachLogger }),
    ...(attachAudit === undefined ? {} : { attachAudit }),
    ...(attachDurableAudit === undefined ? {} : { attachDurableAudit }),
    ...(attachRecordQueue === undefined ? {} : { attachRecordQueue }),
    ...(configures.length === 0
      ? {}
      : {
          configure: async (settings, env, context): Promise<ConfigureOutcome> => {
            const problems: string[] = [];
            const warnings: ConfigureWarning[] = [];
            for (const member of configures) {
              const outcome = await member.configure?.(settings, env, context);
              if (outcome === undefined) continue;
              if (outcome.ok) warnings.push(...(outcome.warnings ?? []));
              else problems.push(...outcome.problems);
            }
            return problems.length > 0 ? { ok: false, problems } : { ok: true, ...(warnings.length === 0 ? {} : { warnings }) };
          },
        }),
    ...(openers.length === 0
      ? {}
      : {
          openStores: (context): MountedStores => {
            const opened: MountedStores[] = [];
            try {
              for (const member of openers) {
                const stores = member.openStores?.(context);
                if (stores !== undefined) opened.push(stores);
              }
            } catch (error) {
              // a member that fails to open leaves none of the earlier ones open
              void Promise.allSettled(opened.map((stores) => stores.close()));
              throw error;
            }
            const rejection = (results: readonly PromiseSettledResult<unknown>[]): void => {
              const failed = results.find((result) => result.status === 'rejected');
              if (failed?.status === 'rejected') throw failed.reason;
            };
            return {
              close: async () => rejection(await Promise.allSettled(opened.map((stores) => stores.close()))),
              stopRuns: async () => rejection(await Promise.allSettled(opened.map((stores) => stores.stopRuns?.()))),
              ready: async () => {
                await Promise.all(opened.map((stores) => stores.ready?.()));
              },
              startProblems: async () => (await Promise.all(opened.map(async (stores) => (await stores.startProblems?.()) ?? []))).flat(),
            };
          },
        }),
  };
  return extension;
}
