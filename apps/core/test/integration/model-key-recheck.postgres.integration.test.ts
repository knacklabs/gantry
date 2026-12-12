import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PostgresOnboardingSetupStore } from '@core/adapters/storage/postgres/repositories/onboarding/setup-store.postgres.js';
import { PostgresOnboardingSetupRepository } from '@core/adapters/storage/postgres/repositories/onboarding/setup-repository.postgres.js';
import { invalidateOnboardingChoices } from '@core/application/onboarding/invalidation.js';
import { OnboardingSetupService } from '@core/application/onboarding/setup-service.js';
import { CURRENT_SETTINGS_READER_VERSION } from '@core/config/settings/settings-import-service.js';
import { settingsToRevisionDocument } from '@core/config/settings/settings-revision-document.js';
import { parseRuntimeSettings } from '@core/config/settings/runtime-settings.js';
import { handleOnboardingModelRoute } from '@core/control/server/routes/browser-onboarding-model.js';
import { handleOnboardingSetupRoute } from '@core/control/server/routes/browser-onboarding-setup.js';
import { handleOnboardingStatusRoute } from '@core/control/server/routes/browser-onboarding-status.js';
import type { OnboardingRouteInput } from '@core/control/server/routes/browser-onboarding.js';
import {
  createPostgresIntegrationRuntime,
  hasPostgresIntegrationDatabase,
  type PostgresIntegrationRuntime,
} from '../harness/postgres-integration-runtime.js';

let runtime: PostgresIntegrationRuntime;
vi.mock('@core/adapters/storage/postgres/runtime-store.js', () => ({
  getRuntimeStorage: () => runtime.storageRuntime,
}));

describe.skipIf(!hasPostgresIntegrationDatabase)(
  'onboarding-model-revalidation: replacing the model key',
  () => {
    const choice = {
      providerId: 'anthropic',
      authMode: 'api_key',
      modelAlias: 'sonnet',
      agentHarness: 'auto',
    };
    const preflight = vi.fn(async () => ({
      ok: true,
      status: 'pass' as const,
    }));
    let setupService: OnboardingSetupService;
    let setups: PostgresOnboardingSetupRepository;

    async function invoke(
      handler: (input: OnboardingRouteInput) => Promise<void>,
      path: string,
      payload: unknown = {},
    ) {
      const req = Readable.from([JSON.stringify(payload)]) as IncomingMessage;
      req.headers = { 'idempotency-key': 'model-recheck' };
      let body = '';
      const res = {
        setHeader() {},
        end(chunk: string) {
          body += chunk;
        },
      } as unknown as ServerResponse;
      await handler({
        req,
        res,
        pathname: `/ui/api/onboarding/${path}`,
        session: { appId: 'app', userId: 'admin' },
        ctx: {
          preflightModelProvider: preflight,
          createOnboardingSetup: (context, choices) =>
            setupService.create(context, choices),
        },
      } as OnboardingRouteInput);
      return JSON.parse(body);
    }

    beforeAll(async () => {
      vi.stubEnv(
        'SECRET_ENCRYPTION_KEY',
        Buffer.alloc(32, 1).toString('base64'),
      );
      runtime = await createPostgresIntegrationRuntime({
        schemaPrefix: 'model_recheck',
      });
      setups = new PostgresOnboardingSetupRepository(runtime.service.db);
      setupService = new OnboardingSetupService(
        new PostgresOnboardingSetupStore(
          runtime.service.db,
          settingsToRevisionDocument(parseRuntimeSettings('')),
          CURRENT_SETTINGS_READER_VERSION,
        ),
      );
      await runtime.service.pool.query(
        "INSERT INTO apps (id, slug, name) VALUES ('app', 'app', 'App')",
      );
    });
    afterAll(async () => {
      try {
        await runtime?.cleanup();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('advances past the model step after successfully checking a replacement key', async () => {
      const check = (apiKey: string) =>
        invoke(handleOnboardingModelRoute, 'model/check', {
          ...choice,
          credentialPayload: { apiKey },
        });
      expect(await check('first-key')).toMatchObject({ status: 'pass' });
      await invoke(handleOnboardingSetupRoute, 'setup', {
        ...choice,
        name: 'Alex',
        jobTitle: 'Developer',
        rolePrompt: 'Build useful software.',
      });
      const original = await setups.getByAppId('app');
      expect(await invoke(handleOnboardingStatusRoute, 'status')).toMatchObject(
        { step: 'workspace' },
      );

      expect(await check('replacement-key')).toMatchObject({ status: 'pass' });
      expect(await invoke(handleOnboardingStatusRoute, 'status')).toMatchObject(
        { step: 'workspace' },
      );
      const refreshed = await setups.getByAppId('app');
      expect(refreshed?.version).toBe(original!.version + 1);
      expect(refreshed?.modelValidationVersion).toBe(refreshed?.version);
      expect(refreshed?.modelValidationFingerprint).not.toBe(
        original?.modelValidationFingerprint,
      );

      // Rechecking the same key does not retire current progress again.
      await check('replacement-key');
      expect(await setups.getByAppId('app')).toEqual(refreshed);

      // A choice save during preflight must win over the older check's snapshot.
      preflight.mockImplementationOnce(async () => {
        await setups.updateChoices({
          appId: 'app',
          setupId: refreshed!.id,
          expectedVersion: refreshed!.version,
          choices: invalidateOnboardingChoices(refreshed!, {
            kind: 'model',
            fingerprint: 'concurrent-model-choice',
          })!,
          now: new Date().toISOString(),
        });
        return { ok: true, status: 'pass' };
      });
      await expect(check('third-key')).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      const concurrent = await setups.getByAppId('app');
      expect(concurrent?.version).toBe(refreshed!.version + 1);
      expect(concurrent?.modelValidationFingerprint).toBeNull();
      expect(concurrent?.modelChoiceFingerprint).toBe(
        'concurrent-model-choice',
      );

      // A check for a different choice cannot validate the saved employee model.
      await check('third-key');
      expect(await setups.getByAppId('app')).toEqual(concurrent);
    });
  },
);
