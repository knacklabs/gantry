import {
  getRuntimeRepositories,
  getRuntimeStorage,
} from '../../adapters/storage/postgres/runtime-store.js';
import type { AppId } from '../../domain/app/app.js';
import type { RuntimeLeasePort } from '../../domain/ports/runtime-lease.js';
import { withSettingsProjectorLease } from '../../domain/ports/settings-projector-lease.js';
import { logger } from '../../infrastructure/logging/logger.js';

/** Apply the latest saved settings revision: writes settings.yaml and reloads state. */
export function createOnboardingSettingsApplier<
  F extends (input: never) => Promise<{ revision: number }>,
>(deps: {
  runtimeHome: string;
  applyRevision: F;
  leases: RuntimeLeasePort;
  reloadRuntimeState: () => Promise<void>;
}) {
  const applyOnboardingSettings = (appId: AppId): Promise<void> =>
    withSettingsProjectorLease(deps.leases, appId, async () => {
      const storage = getRuntimeStorage();
      const settingsRevisions = storage.repositories.settingsRevisions;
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
          ops: getRuntimeRepositories(),
          repositories: storage.repositories,
          appId,
          revision,
          reloadRuntimeState: deps.reloadRuntimeState,
          revisionMirror: {
            settingsRevisions,
            pool: storage.service.pool,
            createdBy: 'control-api:onboarding-projection',
          },
        });
        const latest = await settingsRevisions.getLatestSettingsRevision(appId);
        if (latest && latest.revision <= applied.revision) return;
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
  return { applyOnboardingSettings, applyAfterOnboardingWrite };
}
