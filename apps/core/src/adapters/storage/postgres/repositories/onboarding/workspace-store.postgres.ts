import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { ApplicationError } from '../../../../../application/common/application-error.js';
import { CapabilitySecretService } from '../../../../../application/capability-secrets/capability-secret-service.js';
import type { OnboardingWorkspaceStore } from '../../../../../application/onboarding/workspace-service.js';
import type {
  ProviderConversationDiscoveryPort,
  DiscoveredConversation,
} from '../../../../../application/provider-conversations/provider-conversation-control-use-cases.js';
import type { CapabilitySecretRepository } from '../../../../../domain/ports/repositories.js';
import { invalidateOnboardingChoices } from '../../../../../application/onboarding/invalidation.js';
import { replayOnboardingOperation } from '../../../../../application/onboarding/operations.js';
import type { AppId } from '../../../../../domain/app/app.js';
import type { AgentId } from '../../../../../domain/agent/agent.js';
import type { ConversationId } from '../../../../../domain/conversation/conversation.js';
import type { OnboardingWorkspaceSettingsEditor } from '../../../../../domain/onboarding/ports.js';
import type { OnboardingOperationResult } from '../../../../../domain/onboarding/types.js';
import type {
  ProviderAccount,
  ProviderAccountId,
  ProviderId,
} from '../../../../../domain/provider/provider.js';
import {
  gantryRuntimeSecretRef,
  getOptionalRuntimeSecret,
  isForbiddenRuntimeSecretEnvName,
  normalizeRuntimeSecretRefString,
  parseRuntimeSecretRefString,
} from '../../../../../domain/ports/runtime-secret-provider.js';
import { createRepositoryRuntimeSecretProvider } from '../../../../credentials/repository-runtime-secret-provider.js';
import {
  isProviderRuntimeSecretRefTarget,
  runtimeSecretNameForProviderAccount,
} from '../../../../../domain/provider/provider-runtime-secret-keys.js';
import { stableSha256Json } from '../../../../../shared/stable-hash.js';
import { nowIso } from '../../../../../shared/time/datetime.js';
import { onboardingSetupsPostgres } from '../../schema/onboarding.js';
import type { CanonicalDb } from '../canonical-graph-repository.postgres.js';
import { PostgresCapabilitySecretRepository } from '../capability-secret-repository.postgres.js';
import {
  PostgresConversationRepository,
  PostgresProviderAccountRepository,
} from '../domain-repositories.postgres.js';
import { PostgresSettingsRevisionRepository } from '../settings-revision-repository.postgres.js';
import { PostgresOnboardingSetupRepository } from './setup-repository.postgres.js';
import { PostgresOnboardingOperationRepository } from './operation-repository.postgres.js';

export class PostgresOnboardingWorkspaceStore implements OnboardingWorkspaceStore {
  constructor(
    private readonly db: CanonicalDb,
    private readonly createDiscovery: (
      appId: AppId,
      secrets: CapabilitySecretRepository,
    ) => ProviderConversationDiscoveryPort,
    private readonly identify: (input: {
      appToken: string;
      botToken: string;
    }) => Promise<{ externalUserId: string; teamName: string }>,
    private readonly editSettings: OnboardingWorkspaceSettingsEditor,
    private readonly providerId: ProviderId,
  ) {}

  async connect(input: Parameters<OnboardingWorkspaceStore['connect']>[0]) {
    return this.db.transaction(async (tx) => {
      await lockSetup(tx, input);
      const operations = new PostgresOnboardingOperationRepository(tx);
      const previous = await operations.get(input);
      if (previous)
        return replayOnboardingOperation(previous, input.requestHash);
      const setups = new PostgresOnboardingSetupRepository(tx);
      const setup = (await setups.getByAppId(input.appId))!;
      if (
        setup.version !== input.expectedVersion ||
        !setup.modelValidationFingerprint ||
        setup.modelValidationVersion === null
      )
        changed();
      const now = nowIso();
      const appId = input.appId as AppId;
      const accounts = new PostgresProviderAccountRepository(tx);
      const current = setup.providerAccountId
        ? await accounts.getProviderAccount(
            setup.providerAccountId as ProviderAccountId,
          )
        : null;
      if (
        current &&
        (current.appId !== appId ||
          current.agentId !== setup.agentId ||
          current.providerId !== this.providerId)
      )
        changed();
      const secretRepository = new PostgresCapabilitySecretRepository(tx);
      const runtimeSecrets = createRepositoryRuntimeSecretProvider({
        appId,
        repository: secretRepository,
      });
      const refs: Record<string, string> = {};
      const values: Record<string, string> = {};
      for (const [key, value] of [
        ['app_token', input.appToken],
        ['bot_token', input.botToken],
      ] as const) {
        if (value.includes(':')) {
          try {
            const ref = normalizeRuntimeSecretRefString(value);
            const target = parseRuntimeSecretRefString(ref);
            if (
              (target.source === 'env' &&
                isForbiddenRuntimeSecretEnvName(target.name)) ||
              !isProviderRuntimeSecretRefTarget(this.providerId, key, ref)
            )
              invalidReference();
            const resolved = (
              await getOptionalRuntimeSecret(runtimeSecrets, { ref })
            )?.trim();
            if (!resolved) invalidReference();
            refs[key] = ref;
            values[key] = resolved;
          } catch {
            invalidReference();
          }
        } else values[key] = value;
      }
      const identity = await this.identify({
        appToken: values.app_token!,
        botToken: values.bot_token!,
      });
      let unchanged = false;
      if (
        current &&
        current.externalIdentityRef?.value === identity.externalUserId
      ) {
        try {
          unchanged =
            (
              await getOptionalRuntimeSecret(runtimeSecrets, {
                ref: current.runtimeSecretRefs.app_token,
              })
            )?.trim() === values.app_token &&
            (
              await getOptionalRuntimeSecret(runtimeSecrets, {
                ref: current.runtimeSecretRefs.bot_token,
              })
            )?.trim() === values.bot_token;
        } catch {
          // An unavailable previous reference must not prevent replacing its credentials.
        }
      }
      // Credential rotation changes the workspace choice and invalidates its dependent steps.
      const accountId = unchanged
        ? current!.id
        : (`onboarding-workspace:${setup.id}:${randomUUID()}` as ProviderAccountId);
      const secrets = new CapabilitySecretService(secretRepository);
      for (const [key, value] of Object.entries(values)) {
        if (refs[key]) continue;
        const name = runtimeSecretNameForProviderAccount(
          this.providerId,
          accountId,
          key,
        );
        await secrets.set({
          appId,
          name,
          value,
          actor: { kind: 'human', personId: input.actorId },
        });
        refs[key] = gantryRuntimeSecretRef(name);
      }
      const account: ProviderAccount = {
        id: accountId,
        appId,
        agentId: setup.agentId as AgentId,
        providerId: this.providerId,
        label: identity.teamName,
        status: 'active',
        config: {},
        runtimeSecretRefs: refs,
        externalIdentityRef: {
          kind: 'provider_account',
          value: identity.externalUserId,
        },
        createdAt: unchanged ? current!.createdAt : now,
        updatedAt: now,
      };
      const previousAccount =
        setup.providerAccountId &&
        setup.providerAccountId !== account.id &&
        setup.providerAccountId.startsWith(`onboarding-workspace:${setup.id}:`)
          ? await accounts.getProviderAccount(
              setup.providerAccountId as ProviderAccountId,
            )
          : null;
      if (previousAccount)
        await accounts.disableProviderAccount({
          appId,
          id: previousAccount.id,
          updatedAt: now,
        });
      await accounts.saveProviderAccount(account);
      const discovery = this.createDiscovery(appId, secretRepository);
      const page = await discoverPages(
        discovery,
        { providerAccount: account, limit: 100 },
        1,
      );
      if (!page.items.length) empty();
      const revisions = new PostgresSettingsRevisionRepository(tx);
      const latest = await revisions.getLatestSettingsRevision(appId);
      if (!latest) changed();
      const document = this.editSettings({
        document: latest.settingsDocument,
        account,
        previousAccount: previousAccount ?? undefined,
      });
      if (!document) changed();
      if (
        stableSha256Json(document) !== stableSha256Json(latest.settingsDocument)
      ) {
        const appended = await revisions.appendSettingsRevisionWithExecutor(
          tx,
          {
            appId,
            settingsDocument: document,
            minReaderVersion: latest.minReaderVersion,
            expectedRevision: latest.revision,
            createdBy: input.actorId,
            now,
            note: 'Connect the first employee to a workspace',
          },
        );
        if (appended.status !== 'appended') changed();
      }
      await persistPage(tx, account, page.items);
      const choices = invalidateOnboardingChoices(setup, {
        kind: 'workspace',
        channel: this.providerId,
        providerAccountId: account.id,
        validated: page.items.some(
          (item) => item.joined && (!item.status || item.status === 'active'),
        ),
      });
      const saved = choices
        ? await setups.updateChoices({ ...input, choices, now })
        : setup;
      if (!saved) changed();
      return record(
        operations,
        input,
        {
          setupId: setup.id,
          setupVersion: saved.version,
          agentId: setup.agentId,
          providerAccountId: account.id,
        },
        now,
      );
    });
  }

  async discover(input: Parameters<OnboardingWorkspaceStore['discover']>[0]) {
    const account = await ownedAccount(this.db, input, this.providerId);
    const discovery = this.createDiscovery(
      account.appId,
      new PostgresCapabilitySecretRepository(this.db),
    );
    const limit = input.limit ?? 100;
    if (input.query) {
      return discoverPages(
        discovery,
        {
          providerAccount: account,
          cursor: input.cursor,
          query: input.query,
          limit: 200,
        },
        limit,
      );
    }
    const page = await discovery.discover({
      providerAccount: account,
      cursor: input.cursor,
      limit,
    });
    if (!page.items.length && !page.nextCursor) empty();
    return page;
  }

  async join(input: Parameters<OnboardingWorkspaceStore['join']>[0]) {
    return this.db.transaction(async (tx) => {
      await lockSetup(tx, input);
      const operations = new PostgresOnboardingOperationRepository(tx);
      const previous = await operations.get(input);
      if (previous)
        return replayOnboardingOperation(previous, input.requestHash);
      const setups = new PostgresOnboardingSetupRepository(tx);
      const setup = (await setups.getByAppId(input.appId))!;
      if (setup.version !== input.expectedVersion) changed();
      const account = await ownedAccount(tx, input, this.providerId);
      const discovery = this.createDiscovery(
        account.appId,
        new PostgresCapabilitySecretRepository(tx),
      );
      const membership = {
        providerAccount: account,
        conversationId: input.externalConversationId,
      };
      const item = input.confirmOnly
        ? await discovery.checkMembership(membership)
        : await discovery.join(membership);
      if (
        !item.joined ||
        item.externalId !== input.externalConversationId ||
        (item.status && item.status !== 'active')
      )
        throw new ApplicationError(
          'UNAVAILABLE',
          'The bot is not in this channel. Join the public channel or invite the bot, then retry.',
        );
      const [joinedConversationId] = await persistPage(tx, account, [item]);
      const now = nowIso();
      const choices = invalidateOnboardingChoices(setup, {
        kind: 'workspace',
        channel: this.providerId,
        providerAccountId: account.id,
        validated: true,
      });
      const saved = choices
        ? await setups.updateChoices({ ...input, choices, now })
        : setup;
      if (!saved) changed();
      return record(
        operations,
        input,
        {
          setupId: setup.id,
          setupVersion: saved.version,
          agentId: setup.agentId,
          providerAccountId: account.id,
          conversationId: joinedConversationId,
        },
        now,
      );
    });
  }
}
async function discoverPages(
  discovery: ProviderConversationDiscoveryPort,
  input: Parameters<ProviderConversationDiscoveryPort['discover']>[0],
  minimumMatches: number,
) {
  const maxDiscoveryPages = 5;
  const cursors = new Set<string>();
  const items: DiscoveredConversation[] = [];
  let nextCursor: string | null = input.cursor ?? null;
  for (let pages = 0; pages < maxDiscoveryPages; pages++) {
    if (nextCursor) cursors.add(nextCursor);
    const page = await discovery.discover({
      ...input,
      cursor: nextCursor ?? undefined,
    });
    items.push(...page.items);
    nextCursor = page.nextCursor;
    if (
      items.length >= minimumMatches ||
      !nextCursor ||
      cursors.has(nextCursor)
    )
      break;
  }
  return { items, nextCursor };
}

async function lockSetup(
  db: CanonicalDb,
  input: { setupId: string; appId: string },
) {
  const [row] = await db
    .select({ id: onboardingSetupsPostgres.id })
    .from(onboardingSetupsPostgres)
    .where(
      and(
        eq(onboardingSetupsPostgres.id, input.setupId),
        eq(onboardingSetupsPostgres.appId, input.appId),
      ),
    )
    .for('update');
  if (!row)
    throw new ApplicationError(
      'NOT_FOUND',
      'Employee setup not found. Resume setup and retry.',
    );
}
async function ownedAccount(
  db: CanonicalDb,
  input: { appId: string; providerAccountId: string },
  providerId: ProviderId,
) {
  const setup = await new PostgresOnboardingSetupRepository(db).getByAppId(
    input.appId,
  );
  const account = await new PostgresProviderAccountRepository(
    db,
  ).getProviderAccount(input.providerAccountId as ProviderAccountId);
  if (
    !setup ||
    !account ||
    account.appId !== input.appId ||
    account.agentId !== setup.agentId ||
    setup.providerAccountId !== account.id ||
    account.status !== 'active' ||
    account.providerId !== providerId
  )
    throw new ApplicationError(
      'NOT_FOUND',
      'Choose the workspace saved for this employee.',
    );
  return account;
}
function conversationId(account: ProviderAccount, externalId: string) {
  return `conversation:${account.id}:${externalId}` as ConversationId;
}
async function persistPage(
  db: CanonicalDb,
  account: ProviderAccount,
  items: DiscoveredConversation[],
) {
  const conversations = new PostgresConversationRepository(db);
  const savedIds: ConversationId[] = [];
  for (const item of items) {
    const existing = await conversations.getConversationByExternalRef({
      appId: account.appId,
      providerId: account.providerId,
      providerAccountId: account.id,
      externalConversationId: item.externalId,
      includeInactive: true,
    });
    const now = nowIso();
    if (!item.joined) continue;
    const id = existing?.id ?? conversationId(account, item.externalId);
    await conversations.saveConversation({
      id,
      appId: account.appId,
      providerAccountId: account.id,
      externalRef: item.externalRef ?? {
        kind: 'conversation',
        value: item.externalId,
      },
      kind: item.kind,
      title: item.title,
      status: item.status ?? 'active',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    savedIds.push(id);
  }
  return savedIds;
}
async function record(
  operations: PostgresOnboardingOperationRepository,
  input: {
    setupId: string;
    appId: string;
    idempotencyKey: string;
    requestHash: string;
  },
  resultJson: OnboardingOperationResult,
  createdAt: string,
) {
  const receipt = await operations.record({ ...input, resultJson, createdAt });
  if (receipt.outcome === 'conflict')
    throw new ApplicationError(
      'IDEMPOTENCY_CONFLICT',
      'This request key was already used. Start a new request.',
    );
  return receipt.operation.resultJson;
}
function changed(): never {
  throw new ApplicationError(
    'CONFLICT',
    'Setup changed. Resume the saved employee and retry.',
  );
}
function empty(): never {
  throw new ApplicationError(
    'CONVERSATION_DISCOVERY_EMPTY',
    'No conversations found. Invite the bot to a channel, then retry.',
  );
}

function invalidReference(): never {
  throw new ApplicationError(
    'INVALID_REQUEST',
    'The credential reference is invalid or unavailable. Check the secret name and access, then retry.',
  );
}
