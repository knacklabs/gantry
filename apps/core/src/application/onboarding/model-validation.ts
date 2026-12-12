import type { AppId } from '../../domain/app/app.js';
import type { OnboardingSetupRepository } from '../../domain/onboarding/ports.js';
import type { ModelCredential } from '../../domain/model-credentials/model-credentials.js';
import type { ModelCredentialRepository } from '../../domain/ports/repositories.js';
import { listModelCatalogEntries } from '../../shared/model-catalog.js';
import {
  getModelProviderDefinition,
  normalizeModelCredentialPayload,
  resolveModelCredentialMode,
  type ModelCredentialPayload,
} from '../../shared/model-provider-registry.js';
import { stableSha256Json } from '../../shared/stable-hash.js';
import {
  fingerprintCredentialPayload,
  ModelCredentialService,
} from '../model-credentials/model-credential-service.js';
import { ApplicationError } from '../common/application-error.js';
import { invalidateOnboardingChoices } from './invalidation.js';
import {
  resolveOnboardingModelChoice,
  type OnboardingModelChoiceInput,
} from './model-choice.js';

// Composition supplies main's preflightModelProvider with the deployment settings.
type OnboardingModelPreflight = (input: {
  appId: AppId;
  providerId: string;
  chatAlias: string;
  modelCredentials: ModelCredentialRepository;
}) => Promise<{ ok: boolean; status: 'pass' | 'fail' | 'skipped' }>;

export type OnboardingModelCheckResult =
  | {
      status: 'pass';
      aliases: string[];
      modelChoiceFingerprint: string;
      modelValidationFingerprint: string;
    }
  | { status: 'fail' | 'deployment-deferred'; aliases: []; message: string };

export class OnboardingModelService {
  private readonly facade: ModelCredentialService;

  constructor(
    credentials: ModelCredentialRepository,
    private readonly preflight: OnboardingModelPreflight,
    private readonly setups: Pick<
      OnboardingSetupRepository,
      'getByAppId' | 'updateChoices'
    >,
    audit?: ConstructorParameters<typeof ModelCredentialService>[1],
  ) {
    this.facade = new ModelCredentialService(credentials, audit);
  }

  async check(input: {
    appId: AppId;
    choice: OnboardingModelChoiceInput;
    credentialWritesAllowed: boolean;
    credentialPayload?: unknown;
    actor?: string;
  }): Promise<OnboardingModelCheckResult> {
    const choice = resolveOnboardingModelChoice(input.choice);
    const setup = await this.setups.getByAppId(input.appId);
    const fail: OnboardingModelCheckResult = {
      status: 'fail',
      aliases: [],
      message:
        'Gantry could not check this model configuration. Check Model Access and retry.',
    };
    const deferred: OnboardingModelCheckResult = {
      status: 'deployment-deferred',
      aliases: [],
      message:
        'This deployment manages Model Access outside the browser. Ask its administrator to configure it, then retry.',
    };
    if (
      input.credentialPayload !== undefined &&
      !input.credentialWritesAllowed
    ) {
      return deferred;
    }
    const existing = await this.facade.getActiveCredential({
      appId: input.appId,
      providerId: choice.providerId,
    });
    let credential = existing;
    if (input.credentialPayload !== undefined) {
      const provider = getModelProviderDefinition(choice.providerId)!;
      let payload: ModelCredentialPayload;
      try {
        payload = normalizeModelCredentialPayload({
          providerId: choice.providerId,
          authMode: choice.authMode,
          payload: input.credentialPayload,
        });
      } catch {
        return fail;
      }
      // The candidate exists only for this check. A failed preflight never replaces storage.
      credential = {
        id: credential?.id ?? ('onboarding-candidate' as ModelCredential['id']),
        appId: input.appId,
        providerId: choice.providerId,
        authMode: choice.authMode,
        status: 'active',
        schemaVersion: resolveModelCredentialMode(provider, choice.authMode)
          .version,
        fingerprint: fingerprintCredentialPayload(payload),
        fieldFingerprints: [],
        payload,
        createdAt: credential?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    if (!credential || credential.authMode !== choice.authMode) {
      return input.credentialWritesAllowed ? fail : deferred;
    }
    const candidate = credential;
    const readOnly = async (): Promise<never> => {
      throw new Error('Model preflight cannot mutate credentials.');
    };
    const candidateRepository: ModelCredentialRepository = {
      getModelCredential: async (scope) =>
        scope.appId === input.appId && scope.providerId === choice.providerId
          ? candidate
          : null,
      listModelCredentials: async (scope) => {
        if (scope.appId !== input.appId) return [];
        const { payload: _payload, ...metadata } = candidate;
        return [metadata];
      },
      upsertModelCredential: readOnly,
      disableModelCredential: readOnly,
      deleteModelCredential: readOnly,
    };
    try {
      const result = await this.preflight({
        appId: input.appId,
        providerId: choice.providerId,
        chatAlias: choice.modelAlias,
        modelCredentials: candidateRepository,
      });
      if (!result.ok || result.status !== 'pass') return fail;
    } catch {
      return fail;
    }
    if (
      input.credentialPayload !== undefined &&
      (existing?.authMode !== candidate.authMode ||
        existing.fingerprint !== candidate.fingerprint)
    ) {
      await this.facade.set({
        appId: input.appId,
        providerId: choice.providerId,
        authMode: choice.authMode,
        payload: candidate.payload,
        actor: input.actor,
      });
    }
    const modelValidationFingerprint = stableSha256Json({
      choice: choice.fingerprint,
      credential: candidate.fingerprint,
    });
    const choices = setup
      ? invalidateOnboardingChoices(setup, {
          kind: 'model-validation',
          choiceFingerprint: choice.fingerprint,
          fingerprint: modelValidationFingerprint,
        })
      : null;
    if (setup && choices) {
      const updated = await this.setups.updateChoices({
        appId: input.appId,
        setupId: setup.id,
        expectedVersion: setup.version,
        choices,
        now: new Date().toISOString(),
      });
      if (!updated)
        throw new ApplicationError(
          'CONFLICT',
          'Setup changed during the model check. Retry the check.',
        );
    }
    return {
      status: 'pass',
      aliases: listModelCatalogEntries()
        .filter(
          (entry) =>
            entry.modelRoute.id === choice.providerId &&
            entry.supportedWorkloads.includes('chat'),
        )
        .map((entry) => entry.recommendedAlias)
        .sort(),
      modelChoiceFingerprint: choice.fingerprint,
      modelValidationFingerprint,
    };
  }
}
