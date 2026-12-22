import type { AppId } from '../../domain/app/app.js';
import type { RuntimeEventPublishInput } from '../../domain/events/events.js';
import {
  systemPrincipal,
  type PrincipalRef,
} from '../../domain/identity/principal-ref.js';
import { RUNTIME_EVENT_TYPES } from '../../domain/events/runtime-event-types.js';
import type { CapabilitySecretRepository } from '../../domain/ports/repositories.js';
import type { McpCredentialRef } from '../../domain/mcp/mcp-servers.js';
import {
  assertValidCapabilitySecretName,
  normalizeCapabilitySecretName,
} from '../../domain/capability-secrets/capability-secrets.js';
import type { OwnerAttentionService } from '../attention/owner-attention-service.js';
import { formatMissingGantrySecretsMessage } from '../../shared/user-visible-messages.js';

export type CapabilitySecretStatus = 'ready' | 'needs_secret';
type CapabilitySecretAuditPublisher = (
  event: RuntimeEventPublishInput,
) => Promise<unknown> | unknown;

export class CapabilitySecretService {
  constructor(
    private readonly secrets: CapabilitySecretRepository,
    private readonly audit?: CapabilitySecretAuditPublisher,
    /** Clears the owner's open items that wait for a login once it is stored. */
    private readonly ownerAttention?: Pick<
      OwnerAttentionService,
      'resolveCredential'
    >,
  ) {}

  async list(input: { appId: AppId }) {
    return this.secrets.listSecrets(input);
  }

  async status(input: {
    appId: AppId;
    name: string;
  }): Promise<CapabilitySecretStatus> {
    const name = normalizeCapabilitySecretName(input.name);
    assertValidCapabilitySecretName(name);
    const secret = await this.secrets.getSecret({
      appId: input.appId,
      name,
    });
    return secret?.value ? 'ready' : 'needs_secret';
  }

  async set(input: {
    appId: AppId;
    name: string;
    value: string;
    actor?: PrincipalRef;
    allowedCapabilityIds?: string[];
  }) {
    const name = normalizeCapabilitySecretName(input.name);
    assertValidCapabilitySecretName(name);
    const metadata = await this.secrets.upsertSecret({
      appId: input.appId,
      name,
      value: input.value,
      actor: input.actor,
      allowedCapabilityIds: input.allowedCapabilityIds,
    });
    await this.publishAudit({
      appId: input.appId,
      actor: input.actor ?? systemPrincipal('capability-secret-service'),
      eventType: RUNTIME_EVENT_TYPES.CREDENTIAL_CAPABILITY_UPDATED,
      payload: {
        name: metadata.name,
        allowedCapabilityIds: metadata.allowedCapabilityIds,
        updatedAt: metadata.updatedAt,
      },
    });
    await this.ownerAttention?.resolveCredential({
      appId: input.appId,
      name: metadata.name,
      isStored: async (name) =>
        (await this.status({ appId: input.appId, name }).catch(
          () => 'needs_secret',
        )) === 'ready',
    });
    return metadata;
  }

  async unset(input: {
    appId: AppId;
    name: string;
    actor?: PrincipalRef;
  }): Promise<boolean> {
    const name = normalizeCapabilitySecretName(input.name);
    assertValidCapabilitySecretName(name);
    const deleted = await this.secrets.deleteSecret({
      appId: input.appId,
      name,
    });
    if (deleted) {
      await this.publishAudit({
        appId: input.appId,
        actor: input.actor ?? systemPrincipal('capability-secret-service'),
        eventType: RUNTIME_EVENT_TYPES.CREDENTIAL_CAPABILITY_REMOVED,
        payload: { name },
      });
    }
    return deleted;
  }

  async resolveEnv(input: {
    appId: AppId;
    names: readonly string[];
    allowedCapabilityIds?: readonly string[];
  }): Promise<{
    env: Record<string, string>;
    missing: string[];
  }> {
    const env: Record<string, string> = {};
    const missing: string[] = [];
    for (const rawName of uniqueNames(input.names)) {
      const name = normalizeCapabilitySecretName(rawName);
      assertValidCapabilitySecretName(name);
      const secret = await this.secrets.getSecret({
        appId: input.appId,
        name,
      });
      if (!secret?.value) {
        missing.push(name);
        continue;
      }
      if (
        secret.allowedCapabilityIds.length > 0 &&
        !secret.allowedCapabilityIds.some((capabilityId) =>
          (input.allowedCapabilityIds ?? []).includes(capabilityId),
        )
      ) {
        missing.push(name);
        continue;
      }
      env[name] = secret.value;
    }
    return { env, missing };
  }

  async resolveMcpCredentialRefs(input: {
    appId: AppId;
    refs: readonly McpCredentialRef[];
    allowedCapabilityIds?: readonly string[];
  }): Promise<{
    credentialEnv: Record<string, string>;
    missing: string[];
  }> {
    const resolved = await this.resolveEnv({
      appId: input.appId,
      names: input.refs.map((ref) => ref.name),
      allowedCapabilityIds: input.allowedCapabilityIds,
    });
    return { credentialEnv: resolved.env, missing: resolved.missing };
  }

  private async publishAudit(input: RuntimeEventPublishInput): Promise<void> {
    if (!this.audit) return;
    await this.audit(input);
  }
}

/**
 * Records each declared login that is not stored yet for the owner, and
 * returns those names. The chat only learns that some login is missing.
 */
export async function recordMissingSkillSecrets(input: {
  secrets: CapabilitySecretRepository;
  ownerAttention: Pick<OwnerAttentionService, 'record'>;
  appId: AppId;
  agentId: string;
  skillName: string;
  names: readonly string[];
}): Promise<string[]> {
  const service = new CapabilitySecretService(input.secrets);
  const missing: string[] = [];
  for (const name of uniqueNames(input.names)) {
    // An invalid name cannot be stored, so there is nothing for the owner to add.
    const status = await service
      .status({ appId: input.appId, name })
      .catch(() => 'invalid' as const);
    if (status !== 'needs_secret') continue;
    missing.push(name);
    await input.ownerAttention.record({
      appId: input.appId,
      agentId: input.agentId,
      event: {
        kind: 'credential_missing',
        login: 'secret',
        name,
        neededBy: { type: 'skill', name: input.skillName },
      },
    });
  }
  return missing;
}

export function missingSecretMessage(names: readonly string[]): string {
  return formatMissingGantrySecretsMessage(uniqueNames(names));
}

function uniqueNames(names: readonly string[]): string[] {
  return [
    ...new Set(
      names
        .map(normalizeCapabilitySecretName)
        .filter((name) => name.length > 0),
    ),
  ];
}
