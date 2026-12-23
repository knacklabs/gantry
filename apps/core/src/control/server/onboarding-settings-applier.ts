import type { SettingsRevisionRepository } from '../../domain/ports/fleet-capability-state.js';
import type { AppId } from '../../domain/app/app.js';
import type { RuntimeLeasePort } from '../../domain/ports/runtime-lease.js';
import { withSettingsProjectorLease } from '../../domain/ports/settings-projector-lease.js';
import { logger } from '../../infrastructure/logging/logger.js';

/** Apply the latest saved settings revision: writes settings.yaml and reloads state. */
export function createOnboardingSettingsApplier<
  S,
  F extends (input: never) => Promise<{ revision: number; settings: S }>,
>(deps: {
  /** Settings the running process holds now, taken before the apply. */
  currentSettings: () => S;
  /** The handler the settings watcher calls; run here so channels connect before the request returns. */
  onSettingsApplied?: (previous: S, next: S) => Promise<void> | void;
  runtimeHome: string;
  /** The runtime stores the apply reads and writes. */
  storage: () => {
    ops: unknown;
    repositories: { settingsRevisions: SettingsRevisionRepository };
    pool: unknown;
  };
  applyRevision: F;
  leases: RuntimeLeasePort;
  reloadRuntimeState: () => Promise<void>;
}) {
  const applyOnboardingSettings = (appId: AppId): Promise<void> =>
    withSettingsProjectorLease(deps.leases, appId, async () => {
      const storage = deps.storage();
      const settingsRevisions = storage.repositories.settingsRevisions;
      const previous = structuredClone(deps.currentSettings());
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const revision =
          await settingsRevisions.getLatestSettingsRevision(appId);
        if (!revision) {
          throw new Error(
            'No saved settings revision is available for onboarding.',
          );
        }
        const applied = await deps.applyRevision(<Parameters<F>[0]>{
          runtimeHome: deps.runtimeHome,
          ops: storage.ops,
          repositories: storage.repositories,
          appId,
          revision,
          reloadRuntimeState: deps.reloadRuntimeState,
          revisionMirror: {
            settingsRevisions,
            pool: storage.pool,
            createdBy: 'control-api:onboarding-projection',
          },
        });
        const latest = await settingsRevisions.getLatestSettingsRevision(appId);
        if (latest && latest.revision <= applied.revision) {
          await deps.onSettingsApplied?.(previous, applied.settings);
          return;
        }
      }
      throw new Error('Settings kept changing while applying onboarding.');
    });
  // The write is already committed; a failed apply must not turn it into an
  // error. The verification step applies again before it relies on the settings.
  const applyAfterOnboardingWrite = async <T>(
    appId: string,
    result: T,
  ): Promise<T> => {
    try {
      await applyOnboardingSettings(appId as AppId);
    } catch (err) {
      logger.warn({ err, appId }, 'Applying onboarding settings failed');
    }
    return result;
  };
  /** Apply the saved settings right after a workspace connect or join commits. */
  const wrapWorkspaceService = <
    T extends {
      connect: (...args: never[]) => Promise<object>;
      join: (...args: never[]) => Promise<object>;
    },
  >(
    service: T,
  ): T => {
    const connect = service.connect.bind(service);
    const join = service.join.bind(service);
    const appIdOf = (args: unknown[]) => (args[0] as { appId: string }).appId;
    service.connect = (async (...args: never[]) =>
      applyAfterOnboardingWrite(
        appIdOf(args),
        await connect(...args),
      )) as T['connect'];
    service.join = (async (...args: never[]) =>
      applyAfterOnboardingWrite(
        appIdOf(args),
        await join(...args),
      )) as T['join'];
    return service;
  };
  return {
    applyOnboardingSettings,
    applyAfterOnboardingWrite,
    wrapWorkspaceService,
  };
}
