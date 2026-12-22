import {
  ensureAgentCredentialBinding as ensureApplicationAgentCredentialBinding,
  ensureModelCredentialBinding as ensureApplicationModelCredentialBinding,
} from '../../application/credentials/agent-credential-service.js';
import type { OwnerAttentionService } from '../../application/attention/owner-attention-service.js';
import type { AppId } from '../../domain/app/app.js';
import type { RuntimeEventPublishInput } from '../../domain/events/events.js';
import type { AgentCredentialBroker } from '../../domain/ports/agent-credential-broker.js';
import type { ModelCredentialRepository } from '../../domain/ports/repositories.js';
import type { CredentialBrokerProfile } from '../../domain/models/credentials.js';
import { GantryModelGatewayBroker } from '../llm/anthropic-claude-agent/gantry-model-gateway.js';

// Structural shape of the per-provider gateway rate caps the broker consumes.
// Declared inline (not imported) so this factory adds no extra provider-named
// import path; it is assignable from the runtime `limits` settings block.
interface GatewayProviderRateLimits {
  providers: Record<string, { requestsPerMinute: number }>;
}

export interface AgentCredentialBrokerFactoryOptions {
  mode: CredentialBrokerProfile;
  broker?: AgentCredentialBroker;
  modelCredentials?: ModelCredentialRepository;
  gatewayBindHost?: string;
  publishRuntimeEvent?: (
    event: RuntimeEventPublishInput,
  ) => Promise<unknown> | unknown;
  // Live settings getter for per-provider gateway rate caps (so a reload applies
  // without rebuilding the broker). Absent -> no caps.
  limits?: () => GatewayProviderRateLimits;
  /** Records a model request that found no stored login, for the owner. */
  ownerAttention?: Pick<OwnerAttentionService, 'record'>;
}

export async function createAgentCredentialBroker(
  options: AgentCredentialBrokerFactoryOptions,
): Promise<AgentCredentialBroker | undefined> {
  if (options.broker) return options.broker;
  if (options.mode !== 'gantry') return undefined;
  if (!options.modelCredentials) {
    throw new Error(
      'Gantry Model Gateway requires a model credential repository.',
    );
  }
  return new GantryModelGatewayBroker(options.modelCredentials, {
    bindHost: options.gatewayBindHost,
    audit: options.ownerAttention
      ? recordMissingModelLogins(
          options.ownerAttention,
          options.publishRuntimeEvent,
        )
      : options.publishRuntimeEvent,
    ...(options.limits ? { limits: options.limits } : {}),
  });
}

type RuntimeEventPublisher = (
  event: RuntimeEventPublishInput,
) => Promise<unknown> | unknown;

/** Forwards every gateway audit event, and records a missing model login. */
function recordMissingModelLogins(
  ownerAttention: Pick<OwnerAttentionService, 'record'>,
  publish: RuntimeEventPublisher | undefined,
): RuntimeEventPublisher {
  return async (event) => {
    const payload = event.payload as
      | { outcome?: unknown; providerId?: unknown }
      | undefined;
    if (
      payload?.outcome === 'credential_missing' &&
      typeof payload.providerId === 'string' &&
      event.agentId
    ) {
      await ownerAttention.record({
        appId: event.appId as AppId,
        agentId: event.agentId,
        ...(event.conversationId
          ? { conversationId: event.conversationId }
          : {}),
        event: {
          kind: 'credential_missing',
          login: 'model',
          providerId: payload.providerId,
        },
      });
    }
    return publish?.(event);
  };
}

export async function ensureModelCredentialBinding(input: {
  mode: CredentialBrokerProfile;
  broker?: AgentCredentialBroker;
  modelCredentials?: ModelCredentialRepository;
  gatewayBindHost?: string;
  publishRuntimeEvent?: (
    event: RuntimeEventPublishInput,
  ) => Promise<unknown> | unknown;
}): Promise<{ created?: boolean } | undefined> {
  const broker = await createAgentCredentialBroker({
    mode: input.mode,
    broker: input.broker,
    modelCredentials: input.modelCredentials,
    gatewayBindHost: input.gatewayBindHost,
    publishRuntimeEvent: input.publishRuntimeEvent,
  });
  return ensureApplicationModelCredentialBinding({
    mode: input.mode,
    broker,
  });
}

export async function ensureAgentCredentialBinding(input: {
  mode: CredentialBrokerProfile;
  broker?: AgentCredentialBroker;
  modelCredentials?: ModelCredentialRepository;
  gatewayBindHost?: string;
  publishRuntimeEvent?: (
    event: RuntimeEventPublishInput,
  ) => Promise<unknown> | unknown;
  name: string;
  identifier: string;
}): Promise<{ created?: boolean } | undefined> {
  const broker = await createAgentCredentialBroker({
    mode: input.mode,
    broker: input.broker,
    modelCredentials: input.modelCredentials,
    gatewayBindHost: input.gatewayBindHost,
    publishRuntimeEvent: input.publishRuntimeEvent,
  });
  return ensureApplicationAgentCredentialBinding({
    mode: input.mode,
    broker,
    name: input.name,
    identifier: input.identifier,
  });
}
