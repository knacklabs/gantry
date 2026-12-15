import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
} from '../harness/postgres-integration-runtime.js';
import {
  createDefaultRuntimeSettings,
  saveRuntimeSettings,
} from '@core/config/settings/runtime-settings.js';
import { SettingsDesiredStateService } from '@core/config/settings/desired-state-service.js';
import { startSettingsReloadWatcher } from '@core/runtime/settings-reload-watcher.js';
import { createRuntimeApp } from '@core/app/bootstrap/runtime-app.js';
import { systemPrincipal } from '@core/domain/identity/principal-ref.js';
import type { AppId } from '@core/domain/app/app.js';
import { resolveConversationBrowserProfile } from '@core/shared/browser-profile-scope.js';
import { PostgresBrowserProfileSnapshotRepository } from '@core/adapters/storage/postgres/repositories/browser-profile-snapshot-repository.postgres.js';
import { LocalBrowserProfileArtifactStore } from '@core/adapters/artifacts/browser-profiles/local-browser-profile-artifact-store.js';

// Audit: real events, settings reconcile and worker disk state own this contract.
// A removed callback, ignored ownership or a missing age/lock check leaves logins
// behind or destroys another employee's copy. Closest browser-profile-snapshot
// integration proves byte transfer, not deletion. New owner; no production seam.
// Extend this owner for a worker that misses deletion and recreation revisions:
// the real boot callback must consume the event even when folder sets match.
// The prior folder-removal case cannot catch that guard. No new test hook.
// reason: This integration test needs the Postgres database supplied by CI.
it.runIf(hasPostgresIntegrationDatabase)(
  "a worker removes its copies of a deleted employee's saved logins at the next settings change and at start, and keeps other and re-created employees' copies",
  async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'gantry-profile-sweep-'),
    );
    const runtime = await createPostgresIntegrationRuntime({
      schemaPrefix: 'profile_sweep',
    });
    const appId = 'default' as AppId;
    const settings = createDefaultRuntimeSettings();
    for (const folder of ['sales', 'sales-support']) {
      settings.agents[folder] = {
        folder,
        name: folder,
        delegates: [],
        bindings: {},
        sources: { skills: [], tools: [], mcpServers: [] },
        capabilities: [],
        accessPreset: 'locked',
      };
    }
    saveRuntimeSettings(root, settings);
    // Isolate the real filesystem owner while retaining the real DB and leases.
    vi.resetModules();
    vi.doMock('@core/config/index.js', async (original) => ({
      ...(await original<Record<string, unknown>>()),
      DATA_DIR: path.join(root, 'data'),
    }));
    const profiles = await import('@core/runtime/browser-profiles.js');
    const sync = await import('@core/runtime/browser-profile-sync.js');
    const store =
      await import('@core/adapters/storage/postgres/runtime-store.js');
    store._setRuntimeStorageForTest(runtime.storageRuntime);
    const { createSettingsAppliedHandler } =
      await import('@core/app/bootstrap/settings-applied.js');
    const { getTriggerPattern } = await import('@core/config/index.js');
    const { createChannelWiring } =
      await import('@core/app/bootstrap/channel-wiring.js');
    const leases = { tryAcquire: store.tryAcquireRuntimeAdvisoryLease };
    let watcher: ReturnType<typeof startSettingsReloadWatcher> | undefined;
    let held: Awaited<ReturnType<typeof store.tryAcquireRuntimeAdvisoryLease>>;
    try {
      vi.stubEnv('GANTRY_DATABASE_URL', process.env.GANTRY_TEST_DATABASE_URL!);
      vi.stubEnv('SECRET_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
      await new SettingsDesiredStateService({
        ops: runtime.ops,
        repositories: runtime.repositories,
      }).reconcile(settings);
      const name = (folder: string, conversationId: string) =>
        resolveConversationBrowserProfile({
          agentId: folder,
          workspaceKey: folder,
          conversationId,
          providerAccountId: null,
        });
      const recorded = name('sales', 'sl:recorded');
      const historical = name('x'.repeat(60), 'sl:earlier');
      const byName = name('sales', 'sl:left-earlier');
      const other = name('sales-support', 'sl:other');
      const recreated = name('sales', 'sl:new');
      const locked = name('sales', 'sl:busy');
      const old = '2026-01-01T00:00:00.000Z';
      const deletedAt = '2026-06-01T00:00:00.000Z';
      for (const profile of [
        recorded,
        historical,
        byName,
        other,
        recreated,
        locked,
        'gantry',
      ]) {
        profiles.createProfile(profile);
        profiles.updateProfileMetadata(profile, { created_at: old });
      }
      sync.markBrowserProfileActivity(recorded, 'sales-turn', 'sales');
      expect(profiles.getProfile(recorded)?.metadata.agent_folder).toBe(
        'sales',
      );
      // The owner survives snapshot storage and restoration onto another worker.
      sync.registerBrowserProfileSync({
        store: new LocalBrowserProfileArtifactStore(
          path.join(root, 'artifacts'),
        ),
        repository: new PostgresBrowserProfileSnapshotRepository(
          runtime.service.db,
        ),
        leases,
        workerInstanceId: 'worker-a',
      });
      const local = profiles.getProfile(recorded)!;
      fs.writeFileSync(path.join(local.userDataDir, 'Local State'), '{}');
      const lock = await profiles.acquireProfileLock(recorded, leases);
      await lock.release();
      expect(
        (
          await sync.snapshotBrowserProfile({
            ...local,
            profileName: recorded,
            profileDir: local.dir,
            agentFolder: 'sales',
            snapshotLeaseGeneration: lock.generation,
          })
        ).status,
      ).toBe('written');
      expect(
        (
          await new PostgresBrowserProfileSnapshotRepository(
            runtime.service.db,
          ).getBrowserProfileSnapshot(recorded)
        )?.agentFolder,
      ).toBe('sales');
      fs.rmSync(local.dir, { recursive: true, force: true });
      const restored = profiles.createProfile(recorded);
      expect(
        (
          await sync.restoreBrowserProfile({
            profileName: recorded,
            profileDir: restored.dir,
            userDataDir: restored.userDataDir,
          })
        ).status,
      ).toBe('restored');
      expect(profiles.getProfile(recorded)?.metadata.agent_folder).toBe(
        'sales',
      );
      profiles.updateProfileMetadata(recorded, { created_at: old });
      profiles.updateProfileMetadata(recreated, {
        created_at: '2026-07-01T00:00:00.000Z',
        agent_folder: 'sales',
      });
      held = await leases.tryAcquire(`browser-profile:${locked}`);
      expect(held).toBeDefined();
      await runtime.repositories.runtimeEvents.appendRuntimeEvent({
        appId,
        eventType: 'identity.deleted',
        actor: systemPrincipal('test'),
        payload: { folder: 'sales', deletedAt, browserProfiles: [historical] },
      });
      const sweep = (folders: string[]) =>
        profiles.sweepDeletedEmployeeBrowserProfiles({
          appId,
          events: runtime.repositories.runtimeEvents,
          leases,
          currentAgentFolders: folders,
        });
      const app = createRuntimeApp({ opsRepository: runtime.ops });
      watcher = startSettingsReloadWatcher({
        runtimeHome: root,
        app,
        ops: runtime.ops,
        repositories: runtime.repositories,
        pollIntervalMs: 20,
        onSettingsApplied: createSettingsAppliedHandler(
          createChannelWiring(app, { getTriggerPattern }),
          { appId, events: runtime.repositories.runtimeEvents, leases },
        ),
      });
      // Both snapshots contain sales: this worker missed the intermediate
      // deletion settings and next observes the re-created employee instead.
      settings.agents.sales.name = 'Re-created sales';
      saveRuntimeSettings(root, settings);
      // Each profile takes its own database lease; the first removal does not
      // mean the rest of the asynchronous settings callback has finished.
      await vi.waitFor(
        () => {
          for (const profile of [recorded, historical, byName])
            expect(profiles.getProfile(profile)).toBeNull();
        },
        { timeout: 5000 },
      );
      for (const profile of [other, recreated, locked, 'gantry'])
        expect(profiles.getProfile(profile)).not.toBeNull();
      watcher.close();
      watcher = undefined;
      await held!.release();
      held = undefined;
      // Startup scans retained events even when the worker missed the change.
      profiles.createProfile(historical);
      profiles.updateProfileMetadata(historical, { created_at: old });
      await sweep(['sales', 'sales-support']);
      expect(profiles.getProfile(historical)).toBeNull();
      expect(profiles.getProfile(locked)).toBeNull();
      for (const profile of [other, recreated, 'gantry'])
        expect(profiles.getProfile(profile)).not.toBeNull();
    } finally {
      watcher?.close();
      await held?.release();
      sync.registerBrowserProfileSync(null);
      vi.doUnmock('@core/config/index.js');
      vi.unstubAllEnvs();
      await runtime.cleanup();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
  60_000,
);
