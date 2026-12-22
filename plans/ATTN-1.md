# Owners see and fix what their AI employees get stuck on, and can manage tool servers fully

5 parts · Risks: deleting a tool server cannot be undone · New moving parts: owner attention items table, Console tool discovery

## What changes for you

- When an AI employee cannot do something (a refused access request, an approval card that could not be delivered, a missing login, or an internal error), Gantry records it and shows it on the Console Waiting on you page instead of telling the chat user.
- The sidebar shows a count of open items on Waiting on you, and Overview shows a tile for them; each item links to the screen where the owner fixes it and clears when fixed or dismissed.
- In the chat, the person sees at most one short line, "I cannot do that yet, I have let the team know." They never see the reason, server names, login names or setup steps. Today some messages tell them to "Add it in Credential Center"; those go too.
- Approval cards for approvers still appear in the chat as they do today. Only refusals, failures and missing logins move to the Console.
- When a login is missing, the item names it and says how to add it. For a model provider, the link opens Model providers. For a skill, job or tool server login, the item shows the command that adds it, because the Console has no screen for these logins yet.
- On a tool server (MCP server) page the owner can choose and change which of its discovered tools employees may use, at any time, without replacing the server.
- The tool list comes from the server itself. For a local-process server, or a server that needs a login when no employee with that login is attached yet, you type the tool names instead.
- An attached tool server lists its tools in the employee Access, Capabilities window, so the owner can grant them per employee.
- The owner can delete a tool server with a clear confirmation that says which employees lose it.
- Tool server errors in the Console are written in plain words with the next step.

Design: none (these changes reuse the Waiting on you page, the Tools server page, the employee Access window and the shared confirmation dialog, and follow the Roster and Tools design language)

## Why

Owners cannot see or fix the gaps their AI employees hit, because refused requests and failures leave no record and employees pass system wording to chat users; managing tool servers is broken because allowed tools cannot be changed after adding, attached tools are not listed per employee, deleting is unclear and errors are vague.

## Done when

1. **When an employee request is refused or fails, the owner sees an item on Waiting on you, with a sidebar count and an Overview tile, that links to the fix and clears when fixed or dismissed.**
2. **The chat user never receives the refusal or setup details.**
3. **The owner can change a tool server allowed tools from its discovered tool list on the server page, and attached employees can use them without reattaching.**
4. **An attached tool server tools appear in the employee Access, Capabilities window and can be granted per employee.**
5. **The owner can delete a tool server after a confirmation naming the employees that lose it.**
6. **Tool server errors in the Console say in plain words what went wrong and what to do next.**

## Risks

Risks: deleting a tool server cannot be undone - the confirmation names every employee that loses it, and Gantry takes their access away before it removes the server. The new table is added with no change to existing data.

## For the builders

### Done-when details

**What is there today (found while planning).**

- **Donna's DeepWiki refusal.** The agent calls `request_access` with `target.kind=mcp_capability`. This reaches `requestOnlyCapabilityHandler` in `apps/core/src/jobs/ipc-admin-handlers.ts:309`.
  - `attachReviewedMcpCapabilityCandidate` (`apps/core/src/jobs/ipc-request-only-capability-review.ts:29`) calls `buildReviewedMcpCapabilityCandidate` (`apps/core/src/application/mcp/mcp-capability-candidate.ts`).
  - That function calls `normalizeMcpToolScope` (`apps/core/src/shared/mcp-tool-scope.ts:14`). When the server has no allowed patterns, it throws a plain `Error`: "MCP tool scope cannot be narrowed for X because the server definition has no reviewed tools".
  - The handler turns it into `reject(err.message, 'invalid_request')` at `ipc-admin-handlers.ts:332`. This happens before any `pending_access_requests` row or approval card exists, so the owner sees nothing.
  - Other refusals that only the owner can fix:
    - "MCP source X is not active for this agent" (`mcp-capability-candidate.ts:53-56`);
    - "MCP tool scope Y is not within the reviewed tools" (from `normalizeMcpToolScope`);
    - the catalog conflict at `:338`;
    - "requires a configured approval surface" at `:209` and `:327`.
- **Messages the host posts in the chat.** `startRequestOnlyCapabilityReview` (`ipc-admin-handlers.ts:497`) posts straight into the chat through `deps.sendMessage` (`:658`):
  - "Not approved: X. Reason: missing approving principal." (`:639`);
  - "I could not finish that setup request…" from the catch (`:647`). The catch also handles a delivery failure, which is thrown at `:559`.
  - `requestMcpServerHandler` has its own catch at `:293-301`.
- **Undelivered approval cards.** Every channel approval card goes through `createPermissionApprovalRequester` (`apps/core/src/channels/permission-approval-requester.ts:69`). It is wired once in `apps/core/src/app/bootstrap/channel-wiring.ts:196`. It returns `{ kind: 'delivery_failure' }` when a card cannot be sent (`:123`, `:140`, `:214`).
- **Missing-login wording that reaches the chat or the agent.**
  - `formatDeclaredGantrySecretLines` (`apps/core/src/shared/user-visible-messages.ts:22`) is used in the skill install reply (`apps/core/src/jobs/skill-install-assets.ts:77`) and in `formatAvailableNowMessage` (`apps/core/src/jobs/ipc-skill-permission-review.ts:412`).
  - `formatMissingGantrySecretsMessage` (`:31-32`) is used:
    - in the error thrown by `resolveCredentialValues` (`apps/core/src/application/mcp/mcp-server-materialization.ts:149`);
    - in the job readiness blocker `mcpCredentialBlocker` (`apps/core/src/application/jobs/job-readiness-service.ts:693-705`, with the "Add the required credentials in Credential Center" action at `:703`);
    - by `missingSecretMessage` (`apps/core/src/application/capability-secrets/capability-secret-service.ts:152`).
  - The skill install tool result tells the agent "add the required login in Credential Center" (`apps/core/src/runner/mcp/tools/service-formatters.ts:476`).
  - The agent guidance tells it to suggest Credential Center to the user: `apps/core/src/shared/capability-guidance.ts:32,35` and `apps/core/src/application/agents/prompt-profile-defaults.ts:97`.
  - `McpServerService.materializeForAgent` recognises a missing login by matching that wording with a regular expression (`mcp-server-service.ts:567-573`). Changing the wording breaks that match, so the error needs a type.
  - The Console has no screen for these logins. They are app-wide secrets, set with `gantry credentials access set <NAME>` (`apps/core/src/cli/credentials.ts:40`) through `CapabilitySecretService.set`.
- **A fix already in progress.** The fix `fix/when-an-ai-employee-hits-an-access-or-se` rewords the agent's guidance in 10 files. Its scope is `prompt-profile-service.ts`, `ipc-admin-authorization.ts`, `runner/mcp/context.ts`, `runner/mcp/tools/{admin-permissions,service-browser-guidance,service,settings}.ts` and three unit tests. No ATTN-1 part touches those 10 files.
- **Waiting on you.** It shows only questions. The page is `apps/web/src/features/operations/routes/interactions-route.tsx`, which uses `questionsQuery` → `GET /ui/api/questions` (`apps/core/src/control/server/routes/browser-questions.ts`).
  - The sidebar counts come from `GET /ui/api/navigation-summary` (`browser-navigation-summary.ts`), shown by `navigationCountDetails` in `apps/web/src/app/app-navigation.tsx`.
  - Overview has three `MetricTile`s (`overview-route.tsx:33-65`).
- **Allowed tools.** They can be set only when a server is added, under Advanced (`mcp-connect-server-dialog.tsx:278-292`).
  - `browser-mcp-servers.ts` has connect, bulk attach, test, disable, reconnect and per-employee binding routes. It has no update and no delete.
  - `McpServerService` has no update and no delete either, and it has no database handle. Transactions live in repositories, as in `disableAgentBinding`, or in the route, as in `grantConsoleMcpAttachments`.
  - `testServer` says "It did not contact the server or discover tools".
  - Tool discovery exists only in the runtime proxy: `McpToolProxy.listTools` → `fetchAndCacheInventory` → `connectMcpToolProxyClient` + `fetchMcpToolListPages`. It needs an employee binding and that employee's credentials (`resolveMcpCredentialEnvForAgent`; see `mcpCapabilityDriftDiagnostics` in `routes/mcp-servers.ts:366`).
- **Capabilities.** `grantMcpServerCapability` (`apps/core/src/application/mcp/mcp-attachment-capability.ts`) returns early when `allowedToolPatterns` is empty. So a server added without allowed tools never gets a catalog capability, and the Capabilities window (`agent-setup-manager.tsx`, fed by `GET /ui/api/agents/:id/capabilities` in `browser-agents.ts:261`) has nothing to list. That is the cause of the owner's "capabilities do not list".
  - The Access tab summary shows raw `id@version` (`agent-access-tab.tsx:105`).
  - When an owner unticks a capability, `AgentCapabilityAdministrationService.replaceCapabilities` sets the binding to `disabled`. `syncMcpAttachmentCapabilities` also sets it to `disabled` when patterns are empty. So today "the owner switched it off" and "the server has no tools" are the same stored state.
  - Nothing at runtime reads a catalog item's `status`. `resolveAgentToolRuntimePolicy` and the snapshot callers (`runtime/group-run-context.ts:108`, `application/jobs/job-tool-policy.ts:74`) all go through `projectAgentToolRuntimePolicy` (`apps/core/src/application/agents/agent-tool-runtime-rules.ts:123`). It keeps every active binding's definition whatever the item's status. `listAgentToolAccessSnapshot` (`tool-repository.postgres.ts:198-210`) joins the catalog on the binding status only. Only `send-notification.ts:101-110` checks `definition.status === 'active'`. No code writes a non-active `tool_catalog` status today (`mcp-server-service.ts:182,488` and `skill-service.ts:322` write server and skill rows).
  - An empty server pattern list means "no narrowing" in `intersectMcpToolRulesWithSourceScopes` and `mcpToolNameAllowedBySourceScope` (`shared/mcp-tool-scope.ts:57,80`). So an approved request capability for the same server (`source.kind = 'mcp_capability_proposal'`, built in `mcp-capability-candidate.ts`) keeps working after the server is emptied. Its fingerprint check (`mcp-capability-source-bindings.ts:121`) runs only when a request is approved, not at runtime.
  - Both capability save paths switch off an active binding that the save leaves out and refuse a selected item that is not active: `replaceCapabilities` (`agent-capability-administration-service.ts:275-285`) and `replaceAgentAccessDocument` (`agent-access-document-replacement.ts:146`, `nextCapabilityToolBindings` at `:166-200`).
    - The first gate that refuses a non-active item is `resolveSelectedToolReferences` (`agent-capability-selection.ts:54-81`). It is called at `agent-capability-administration-service.ts:239` and `agent-access-document-replacement.ts:130`, with definitions from `semanticCapabilityDefinitionsForAccess` (`agent-capability-skill-actions.ts:68-97`). Those definitions come from active catalog items only (`:79-82`). So `validateDurableAccessRule` (`agent-capability-selection.ts:63`) throws "Unknown semantic capability" (`shared/durable-access-policy.ts:241-250`) before `ensureAgentToolCatalogItem` or `requireSelectableTools` (`agent-capability-administration-service.ts:546`) runs.
  - **Settings sync and a non-active catalog item.** Every catalog item the owner attaches or approves is saved by `ensureAgentToolCatalogItem` → `saveSemanticCapabilityTool`, with id `tool:capability:<capabilityId>` and name `capability:<capabilityId>` (`agent-tool-catalog-references.ts:172-174`). This covers the attachment capability (`mcp-attachment-capability.ts:64`, binding at `mcp-attachment-capability.postgres.ts:43`) and approved request capabilities (`permission-management-service.ts:206,238`). Today a binding to such an item that stays active while the item is not active breaks every settings sync:
    - `syncRuntimeSettingsFromProjection` exports, then reconciles (`config/settings/restart-sync.ts:122-135`).
    - Export writes every active binding (`readableActiveCapabilities`, `desired-state-export-helpers.ts:71-94`). Its catalog map holds active items only (`desired-state-current-export.ts:106-109`), so a non-active item is written with version `catalog`. Import ignores the version: `settingsCapabilityToToolReference` (`desired-state-capability-reconcile.ts:532-546`) uses only the id.
    - `validateDesiredStateCapabilityReferences` builds definitions from active catalog items only (`desired-state-capability-validation.ts:45-50`). `resolveAgentToolReference` then returns "Unknown semantic capability" (`agent-tool-catalog-references.ts:254-260`), and the validator records "contains unavailable capability" (`desired-state-capability-validation.ts:107`).
    - `partitionStoredRuleCapabilityErrors` treats only stored `RunCommand(` rules as warnings (`shared/stored-rule-capability-errors.ts:11-16`). So the error is hard. `restart-sync.ts:129-136` throws, and so does startup in file-authority mode (`app/bootstrap/startup.ts:167-181`).
    - `SettingsDesiredStateService.reconcile` applies nothing when any reference is invalid (`desired-state-service.ts:138-140`). So turning the error into a warning would still skip the whole reconcile.
    - The reconcile itself would also fail. `toolIdsForReplacement` calls `ensureAgentToolCatalogItem` (`desired-state-capability-reconcile.ts:449`), which throws in `validateDurableAccessRule` (`agent-tool-catalog-references.ts:47-49`) before it reaches the stored-item return at `:100`.
    - Dropping the reference is not safe either. `writeAgentCapabilityBindings` switches off every tool binding that the replacement leaves out (`agent-repository.postgres.ts:327-332`).
    - The reconcile already has the right pattern for MCP sources: a source whose server is not active is skipped with a warning, so the rest still applies (`desired-state-capability-reconcile.ts:494-505`).
- **Deleting a server.**
  - Employee bindings cascade when a server is deleted (`schema/mcp-servers.ts:76`), and audit rows set the server to null (`:118`).
  - After a delete, `syncMcpAttachmentCapabilities` joins through bindings and finds no rows. So a plain delete would leave the `tool:capability:mcp.<name>.<hash>` employee bindings active.
- **Errors.** The catch-all in `browser-mcp-servers.ts:394-401` sends `error.message` with code `INVALID_REQUEST`. The messages contain ids like `mcp:<uuid>` and wording like "Only active MCP servers can be disabled".

1. **Waiting on you shows stuck items (T3, built on the store from T1 and T2).**
   - **Browser API (T3).** `GET /ui/api/attention` returns open items, newest `lastSeenAt` first: `{ items: [{ id, kind, summary, nextStep, employee: { id, name } | null, count, firstSeenAt, lastSeenAt, fix: { label, to, search? } | null }] }`.
     - It is administrator only. Use the same `agents:admin` check as the navigation summary.
     - `POST /ui/api/attention/:id/dismiss` uses `requireBrowserMutationSession` (CSRF and origin). It refuses an id from another app with 404.
     - Put both in a new `browser-attention.ts`, dispatch them in `browser-route-dispatch.ts` and document them in `openapi.ts`, as `/ui/api/questions` is.
   - **The fix link is built on the server from the item's kind and detail, never from text the agent supplied:**
     - a refused tool server request goes to the Tools server page (`/mcp-servers` with the server dialog open, using the existing dialog search parameter);
     - a missing tool server login goes to the same server page;
     - a missing model login goes to `/providers`;
     - a missing skill or job login has no link. Its `nextStep` shows the command `gantry credentials access set <NAME>`;
     - an undelivered approval card goes to the employee's Approvals tab;
     - an internal error goes to `/diagnostics`.
   - **Waiting on you page (T3).** Above the questions, a "Needs your attention" panel lists the items. Each item shows:
     - the plain summary;
     - the next step;
     - the employee name;
     - "Seen 3 times" when the count is more than 1;
     - the last time it was seen;
     - the fix link button, when there is one;
     - a Dismiss button.

     Loading, empty ("Nothing is stuck right now") and error states use `PageState` and `Skeleton`, like the questions panel. The rows are a reusable `AttentionItem` with `compact` and `full` variants: `full` for this page, `compact` for the Overview tile list if it is needed. Render the summary and detail as text only. The command in `nextStep` shows in a copyable code span.
   - **Sidebar and Overview (T3).** The navigation summary adds `attention: { open }` in the administrator branch only. `navigationCountDetails` shows it on Waiting on you. Overview adds a fourth `MetricTile`, "Needs your attention", that links to `/interactions`. The questions tile stays.
   - **Clearing.** An item resolves by itself when its fix happens. Resolving goes through `OwnerAttentionService.resolve(appId, dedupeKey prefix)`:
     - an undelivered approval card resolves when the next card for that employee gets a decision (T1);
     - a missing tool server login resolves on the next successful materialization of that server for that employee (T2);
     - a missing skill, job or tool server login resolves when `CapabilitySecretService.set` stores that name (T2);
     - saving or enabling a model login for a provider resolves the missing model login items (T2, in `browser-model-providers.ts`);
     - saving allowed tools on a server resolves the refused requests for that server (T4);
     - deleting a server resolves every item for it (T5);
     - an internal error resolves only when dismissed.
   - **Proof (T3).** End-to-end test "shows what an employee is stuck on with a link to the fix, counts it in the sidebar and Overview, and clears it when fixed or dismissed", in the new `apps/core/test/e2e/console-waiting-on-you.postgres.e2e.test.ts` (signed-in Console Playwright harness, as in `console-mcp-browse.postgres.e2e.test.ts`).
     - Seed a missing model login item and an internal error item through `OwnerAttentionService.record`. That is the same call the recording points use, and the T1 and T2 end-to-end cases prove the recording points.
     - Check the sidebar count (2), the Overview tile (2), both rows and the fix link going to `/providers`.
     - Save a model login on that page and check that the item is gone after reload and the count is 1.
     - Dismiss the other item and check that the count is gone after reload.
     - Check that a non-administrator session gets 403 from `GET /ui/api/attention` and no `attention` in the navigation summary.

2. **The chat user never gets refusal or setup details (T1 for refusals and failures, T2 for missing logins).**
   - **Store (T1).**
     - **Table.** A new table `owner_attention_items` holds:
       - `id`, `app_id` (references apps, cascade), `kind` and `agent_id` (nullable, no foreign key, so the item outlives a deleted employee and shows "Deleted employee");
       - `conversation_id` (nullable), `summary` (text) and `detail_json` (jsonb);
       - `status` (`open | resolved | dismissed`), `dedupe_key`, `count`, `created_at`, `last_seen_at` and `resolved_at` (nullable).
       - A unique index on (`app_id`, `dedupe_key`), and an index on (`app_id`, `status`, `last_seen_at`).
       - Make the Drizzle migration with the repo's generator, like `20261215084206_damp_talos.sql`.
     - **Repository port.** `OwnerAttentionRepository` in `apps/core/src/domain/ports/repositories.ts` has `record`, `listOpen`, `countOpen`, `dismiss`, `resolveByKeyPrefix`.
       - `record` is one upsert. While the row is open, it adds 1 to `count`, sets `last_seen_at` and refreshes summary and detail.
       - When the row is resolved or dismissed, `record` reopens it with `count = 1`.
     - **Adapter and types.** The Postgres adapter is `owner-attention-repository.postgres.ts`, registered in `domain-repositories.postgres.ts`. The kinds (`access_refused`, `approval_not_delivered`, `credential_missing`, `internal_error`), fix targets and next steps are in a new `apps/core/src/domain/attention/owner-attention.ts`.
     - **Service.** `OwnerAttentionService` (`apps/core/src/application/attention/owner-attention-service.ts`) builds the plain summary and next step from a host template for each kind. Examples:
       - "Donna asked to use DeepWiki tools, but DeepWiki has no tools allowed yet."
       - "Donna's approval card could not be sent to the chat."
       - "Donna needs the login WEATHER_API_KEY for the weather skill."

       It runs summary and detail through `redactSensitiveText`. The agent's `reason` is kept only in `detail_json.reason`, capped at 500 characters. Recording never throws to the caller: on a failure it logs a warning, like the pending-access insert does.
   - **The recording points. These are the only recording points:**
     - **(a) A refused tool request** (`access_refused`, T1).
       - `buildReviewedMcpCapabilityCandidate` checks the owner-fixable cases first and throws a typed `McpCapabilityRefusal { reason: 'server_not_attached' | 'no_allowed_tools' | 'tool_not_allowed', serverId?, serverName, tools }`. This runs before it calls `normalizeMcpToolScope`, which is shared and does not change.
       - The handler at `:332` records the refusal with dedupe key `access_refused:<agentId>:<serverId or name>:<reason>`.
       - The catalog conflict at `:338` and the missing approval surface at `:209` and `:327` are recorded too.
       - Plain input errors that the agent can correct stay as they are and are not recorded. Examples: missing fields, bad patterns.
     - **(b) An undelivered approval card** (`approval_not_delivered`, T1). A new `recordUndeliveredApprovalCards(requester, ownerAttention)` in `owner-attention-service.ts` wraps the requester where `channel-wiring.ts:196` builds it.
       - On `delivery_failure` with an `agentId`, it records `approval_not_delivered:<agentId>`.
       - On a decision, it resolves that key.
       - This covers capability, tool server and per-call cards in one place. `ipc-admin-handlers.ts:559` and `:730` stay as they are, apart from the chat line below.
     - **(c) A missing tool server login** (`credential_missing`, T2).
       - `resolveCredentialValues` throws a typed `MissingCapabilitySecretError { names }` in place of the worded `ApplicationError`.
       - `materializeForAgent` checks the type in place of the regular expression, and records `credential_missing:mcp:<agentId>:<serverId>` through an optional `ownerAttention` constructor option. A successful materialization of that pair resolves it.
       - The run paths pass the option: `runtime/agent-spawn.ts:374`, `runtime/agent-inline.ts:590`, and `materializeSourceMcpCapabilities` (`mcp-tool-proxy-capabilities.ts:48,100`) through a new optional `ownerAttention` in its input, which `McpToolProxy` passes on. The `mcp_list_tools` proxy in `ipc-admin-handlers.ts:834` passes the repository.
     - **(d) A missing skill login** (`credential_missing`, T2).
       - After a skill install (`skill-install-assets.ts:77`, `ipc-skill-permission-review.ts:412`), each declared `requiredEnvVars` name that `CapabilitySecretService.status` reports as unset is recorded as `credential_missing:secret:<NAME>`.
     - **(e) A job blocked on a missing tool server login** (`credential_missing`, T2). `mcpCredentialBlocker` (`job-readiness-service.ts:693`) records `credential_missing:secret:<NAME>` for each missing name, with the job id in the detail. It does this through an optional `ownerAttention` option on the readiness service, passed where it is built for runs.
     - **(f) A missing model login** (`credential_missing`, T2). The model gateway's `credential_missing` outcome (`adapters/llm/anthropic-claude-agent/gantry-model-gateway.ts:405-410`) is recorded by wrapping the `audit` callback in `apps/core/src/adapters/credentials/agent-credential-broker-factory.ts`, so `gantry-model-gateway.ts` does not change. The key is `credential_missing:model:<providerId>`, with the employee from the event's `agentId`.
       - `createAgentCredentialBroker` takes a new optional `ownerAttention` recorder. The factory has no storage handle, so the runtime passes it in where it builds the broker: `app/bootstrap/runtime-app.ts:219-224`, from `getRuntimeStorage().repositories` (the attention repository T1 registers).
       - When `ownerAttention` is given, the factory always passes a wrapped `audit`, even when `publishRuntimeEvent` is absent. `publishGatewayUseAudit` returns early when there is no `audit` (`gantry-model-gateway.ts:595`). The wrapper still forwards every event to `publishRuntimeEvent` when there is one. Other outcomes record nothing.
     - **(g) An internal error** (`internal_error`, T1). These are the catch in `startRequestOnlyCapabilityReview` (`:641`), the catch in `requestMcpServerHandler` (`:293`) and the catch in `startMcpPermissionReview`. The key is `internal_error:<agentId>:<toolName>`.
   - **What the chat and the agent get.**
     - **T1.**
       - In `startRequestOnlyCapabilityReview`, both the "Not approved… Reason…" text and the catch text become the one neutral line "I cannot do that yet, I have let the team know." This is the same wording the fix tells the agent to use.
       - Nothing else from the review is posted in the chat.
       - At a recorded refusal, the reject text returned to the agent says that the request needs the owner, that the owner has been told in the Console, and that the agent should tell the person only that it cannot do this yet. It has no server names, patterns or setup steps.
       - The reject codes stay as they are.
     - **T2.**
       - `formatDeclaredGantrySecretLines` becomes "Some of its actions need a login the team has not added yet. I have let the team know."
       - `formatMissingGantrySecretsMessage` becomes "This needs a login the team has not added yet. I have let the team know." Neither names the login.
       - The job blocker action becomes "The team has been told in the Console. Resume or recheck the job after the login is added."
       - `service-formatters.ts:476` tells the agent that some actions need a login, that the team has been told, and that it must not ask the person for it.
       - `capability-guidance.ts:32,35` and `prompt-profile-defaults.ts:97` stop telling the agent to suggest Credential Center to the person. They keep the rule never to ask for or accept a secret in chat.
       - `missingSecretMessage` follows the shared wording.
   - **Proof.**
     - **Integration (T1).** Postgres integration test `apps/core/test/integration/owner-attention.postgres.integration.test.ts`:
       - the count goes up and last seen moves on a repeat;
       - an item reopens with count 1 after it is resolved or dismissed;
       - resolve by key prefix touches only matching open rows in one app;
       - dismiss is limited to its app;
       - `countOpen` counts per app;
       - redaction removes secret-like text.
     - **Unit (T1).**
       - `apps/core/test/unit/application/mcp-capability-candidate.test.ts`: the typed refusal for each of the three reasons.
       - `apps/core/test/unit/jobs/ipc-admin-handlers.test.ts`: a refusal records and returns the neutral reject; an input error neither records nor changes; a failed review posts only the neutral line.
       - `apps/core/test/unit/bootstrap/channel-wiring.test.ts`: the wrapped requester records a delivery failure and resolves on a decision.
     - **Unit (T2).** Update the cases that pin the old wording, and add record cases, in:
       - `apps/core/test/unit/application/mcp-server-service.test.ts` (typed error, record, resolve);
       - `apps/core/test/unit/application/job-readiness-service.test.ts`;
       - `apps/core/test/unit/jobs/ipc-skill-install-handlers.test.ts`;
       - `apps/core/test/unit/jobs/ipc-skill-permission-review.test.ts`;
       - `apps/core/test/unit/runner/mcp/locked-introspection.test.ts`;
       - `apps/core/test/unit/shared/capability-guidance.test.ts`.

       Add a set-resolves case in the existing capability secret tests.

       Add a missing model login case in `apps/core/test/unit/core/gantry-model-gateway.test.ts`, reusing its token and `audit` harness (around `:715` and `:832`). Build the broker through `createAgentCredentialBroker` with an `ownerAttention` recorder and no `publishRuntimeEvent`. A gateway request for a provider with no active credential gets 503, and the recorder gets one `credential_missing` item with key `credential_missing:model:<providerId>` and the token's employee. A request that succeeds records nothing.
     - **End-to-end.** The new `apps/core/test/e2e/owner-attention-chat.postgres.e2e.test.ts` uses the `permission-prompt-shape.postgres.e2e.test.ts` pattern: the real agent Gantry tool server over IPC, with Telegram's Bot API as the only fake.
       - "records a refused tool request for the owner and tells the chat nothing about why" (T1): a server with no allowed tools is attached to the employee. Its `request_access` `mcp_capability` call gets the neutral reject. The Telegram fake has no message naming the server, "reviewed tools", "approver" or "admin". One open `access_refused` row exists with the server id. A second identical call leaves one row with count 2.
       - "records an approval card that could not be delivered and posts only the neutral line" (T1): the Telegram `sendMessage` for the card fails. An `approval_not_delivered` row exists. The chat gets at most "I cannot do that yet, I have let the team know." If the harness does not build its requester through `channel-wiring.ts`, apply the same `recordUndeliveredApprovalCards` wrapper the way the harness wires the channel. Do not fake the wrapper.
       - "records a missing tool server login for the owner and keeps the login name out of the chat and the tool result" (T2): the server's credential ref has no stored secret, and the agent's `mcp_list_tools` call runs. A `credential_missing:mcp` row exists. The tool result and the Telegram fake contain neither the login name nor "Credential Center". After `CapabilitySecretService.set` stores the name, the row is resolved.

3. **Allowed tools can be changed after adding (T4).**
   - **Discovery.** `GET /ui/api/mcp-servers/:id/tools` returns `{ status: 'listed' | 'needs_login' | 'local_process' | 'unreachable', tools: [{ name, description? }], truncated }`.
     - A new `apps/core/src/application/mcp/mcp-server-tool-discovery.ts` lists the server's tools whatever its allowed patterns are. It uses the same path as the runtime: `validateTransportConfig`, `assertRemoteMcpDestinationPublic`, the configured egress denylist, `connectMcpToolProxyClient` and `fetchMcpToolListPages`, with its page and size limits.
     - When the server has credential refs, it uses the credentials of the first active attached employee (`resolveMcpCredentialEnvForAgent`). If no employee is attached, it returns `needs_login`.
     - `stdio_template` returns `local_process`.
     - Cache it for 60 seconds per server, like `CachedMcpInventory`.
   - **Saving.** `PUT /ui/api/mcp-servers/:id/allowed-tools` takes `{ allowedToolPatterns: string[] }`: exact names or trailing-star patterns, checked with `validateToolPatternPolicy`. It calls a new `McpServerService.updateAllowedTools`, which validates and calls a new `McpServerRepository.updateAllowedTools`.
     - **In one transaction** in `mcp-server-repository.postgres.ts`, the repository:
       - saves the patterns and `updatedAt`;
       - takes `lockAgentMcpBindingSet` for each active attached employee;
       - applies the re-sync rule below.
     - **After the transaction,** the service writes an `update_allowed_tools` audit event. Then the route calls `ctx.syncSettingsFromProjection(appId)` and resolves `access_refused:*:<serverId>:*` attention items.
   - **The re-sync rule** (`mcp-attachment-capability.postgres.ts` and `mcp-attachment-capability.ts`). A binding's status now means only the owner's choice and attach or detach. Whether the server has tools lives on the catalog items.
     - **The server's catalog items** are found by the server's id, never its name: the server's own attachment capability (`capabilityIdForServer`, which hashes the app id and the server id) and every approved request capability whose stored definition has `source.kind = 'mcp_capability_proposal'` and `source.serverId` equal to this server's id (the definition, with its `source`, is kept in the item's `inputSchema`). Keying on the id means a later server with the same name never picks up the old server's items. Put this lookup in one helper in `mcp-attachment-capability.postgres.ts`; T5's delete reuses it.
     - **When the patterns are set,** write the server capability's catalog definition with the new patterns and status `active`. `ensureAgentToolCatalogItem` already rewrites a changed definition with status `active` (`catalogToolMatchesSemanticCapability` → `saveSemanticCapabilityTool`, `domain/tools/agent-tool-catalog-references.ts:84-98`). Set the server's other catalog items back to `active` too. At runtime their patterns are still narrowed to the server's new allowed tools by `intersectMcpToolRulesWithSourceScopes`.

       Create an employee binding only for active attached employees that have no binding row for that capability. These are employees attached while the server had no tools, when `grantMcpServerCapability` returned early.
     - **When the patterns become empty,** set every one of the server's catalog items to `disabled` and leave the employee bindings alone. The bindings keep the owner's per-employee choice, so setting tools again restores it. This replaces the empty-patterns revoke branch in `syncMcpAttachmentCapabilities`.
     - **The runtime honours it.** `projectAgentToolRuntimePolicy` (`agent-tool-runtime-rules.ts:123`) skips a definition that is missing or whose `status` is not `active`, as `send-notification.ts` already does. This one check covers the live policy (which `materializeReviewedMcpCapabilitiesLocked` uses), both snapshot callers and the spawn path. No other catalog item is affected, because no code writes a non-active catalog status today. The SQL in `listAgentToolAccessSnapshot` does not change. The inline lane's own gate (`adapters/llm/anthropic-claude-agent/inline-lane/index.ts:595`) checks only the server scope, which an empty list passes. The call then still goes through `authorizeThirdPartyMcpTool` (`app/bootstrap/inline-agent-loop-tools.ts:309-420`), which checks the run's tool rules and asks for per-call approval when no rule allows the tool. After emptying, the run has no rule for the server, so an emptied server behaves exactly like a server that never had allowed tools. This story does not change that per-call path.
     - **One lookup for non-active items.** A new helper in `domain/tools/agent-tool-catalog-references.ts` takes an app and a capability id and returns the catalog item `tool:capability:<capabilityId>` only when it exists in that app and its status is not `active`. The settings rule and both save paths below use it.
     - **Saving capabilities while a server is empty** neither fails nor switches anything off. In `replaceCapabilities` and `replaceAgentAccessDocument`, a binding whose catalog item is not active is left exactly as stored:
       - Before `resolveSelectedToolReferences` runs (`agent-capability-administration-service.ts:239`, `agent-access-document-replacement.ts:130`), take out of `input.capabilities` every entry whose catalog item is not active and already has an active binding for this employee. These entries never reach `resolveSelectedToolReferences`, `ensureAgentToolCatalogItem` or `requireSelectableTools`.
       - A binding whose catalog item is not active is not switched off when the save leaves it out or when it was taken out above. It is passed to the repository unchanged and still active: in `nextToolBindings` for `replaceCapabilities` (`agent-capability-administration-service.ts:275-300`) and in the output of `nextCapabilityToolBindings` for `replaceAgentAccessDocument` (`agent-access-document-replacement.ts:166-200`). Skipping it in the switch-off filter is not enough, because `writeAgentCapabilityBindings` switches off every existing binding that the list leaves out (`agent-repository.postgres.ts:327-332`).
       - Selecting a non-active item that has no active binding stays in `input.capabilities` and is still refused, by `resolveSelectedToolReferences`.
     - **Never turn on a binding** the owner switched off.
     - **Attach and detach keep their behaviour.** Console attach still turns the binding on through `grantMcpServerCapability`, and detach still revokes.
     - **Settings rule for a binding to a non-active item.** A capability in settings whose catalog item exists in the app but is not active counts as inactive. It is not an error, and the owner's per-employee choice is kept. This follows the warn-and-keep pattern of the MCP source skip (`desired-state-capability-reconcile.ts:494-505`) and of the disabled-server fix (see Notes).
       - **Export** does not change. It keeps writing the active binding, so `settings.yaml` still records the owner's choice. If export dropped it, the next reconcile would switch the binding off.
       - **Validator.** In `validateDesiredStateCapabilityReferences`, when `resolveAgentToolReference` returns an error for a capability, look the capability up with the helper. If a non-active item exists, log a warning in the `[settings]` style and add no error. The validator therefore stays quiet, and `partitionStoredRuleCapabilityErrors` does not change.
       - **Reconcile.** In `toolIdsForReplacement`, a capability that is not in the active definitions and whose item the helper finds keeps that item's id in the replacement, as an active binding, with a warning. It does not call `ensureAgentToolCatalogItem`. The catalog item stays as stored, so the reconcile never turns a disabled item back on. The binding stays active, so `writeAgentCapabilityBindings` does not switch it off.
       - **Still fatal.** A capability with no catalog item at all is still a hard error, as today.
       - `inlineAgentRuntimeCapabilityErrors` needs no change. It already skips a capability that resolves to no tool (`desired-state-capability-reconcile.ts:344`).
       - The runtime check in `projectAgentToolRuntimePolicy` keeps such a binding from giving any access.
   - **Live refresh.** Running employees pick up the change through the same settings projection and live refresh as attach does (b98aa82df). The web invalidates the server, the capabilities and the workflow map queries.
   - **Server page.** On the Overview tab, "Allowed tool names" becomes an "Allowed tools" section with an Edit button. The new `mcp-allowed-tools-editor.tsx` shows:
     - the discovered tools as a searchable checkbox list with descriptions;
     - a "Type tool names" text box, the only input for `needs_login` and `local_process`, with a one-line reason;
     - Save and Cancel.

     The text "All discovered tools are visible…" is replaced with "No tools allowed yet. Choose tools so employees can use this server." The Advanced field in the connect dialog stays.
   - **Proof (T4).**
     - Postgres integration cases in `apps/core/test/integration/mcp-attachment-capability.postgres.integration.test.ts`:
       - from empty to set, an employee attached earlier gets a binding;
       - from set to wider, the catalog definition has the new patterns and no second binding is made;
       - from set to empty, the server's catalog items are disabled (its attachment capability and a seeded approved request capability for it), the binding is unchanged, and the employee cannot use the tools: `resolveAgentToolRuntimePolicy` has no runtime access for the server, and `materializeReviewedMcpCapabilities` gives no reviewed tool for it, so `isReviewedMcpToolAllowed` refuses a tool that was allowed before;
       - set → empty → set, the employee has the tools again without reattaching;
       - a binding the owner switched off stays off after an update;
       - detach then reattach still grants;
       - the existing "only Console attachment grants tools while every detach writer revokes" case stays green;
       - "emptying a server keeps settings sync working and keeps the employee's choice". Seed an approved request capability for the server, empty the server, then call the real `syncRuntimeSettingsFromProjection`. Wire it the way `apps/core/test/integration/employee-save-rollback.postgres.integration.test.ts:29,90` does. This file's own harness stubs `syncSettingsFromProjection` as a no-op (`:94`), and a case built on that stub would prove nothing. Check that:
         - the sync succeeds;
         - the exported settings still list both capabilities for the employee;
         - `SettingsDesiredStateService.reconcile` on those settings returns no invalid references, and both bindings are still active;
         - setting tools again restores runtime access without reattaching;
         - a settings capability with no catalog item at all is still an invalid reference;
       - "saving Capabilities while a server is empty keeps the binding". Empty the server, then save through `replaceCapabilities` and through `replaceAccessDocument`, each once with the server's capability left out and once with it included. After each save the binding is still active in Postgres. Then set tools again and check that runtime access is back without reattaching.
     - Unit cases in `apps/core/test/unit/application/agent-capability-administration-service.test.ts`: while the server's catalog item is disabled, a save that leaves it out and a save that includes it both succeed and keep the binding active, through `replaceCapabilities` and through `replaceAccessDocument`. The save that includes it does not reach `resolveSelectedToolReferences` with that entry. Selecting a disabled item with no active binding is still refused.
     - End-to-end test "the owner picks allowed tools from the server's tool list and an attached employee can call them without reattaching" in the new `apps/core/test/e2e/console-mcp-allowed-tools.postgres.e2e.test.ts`.
       - The only edge fake is the `startMcpTestServer` fixture. The test connects it through `POST /ui/api/mcp-servers` at its `http://127.0.0.1` URL. The product allows loopback IPs over http (`mcp-server-policy.ts:119-126`), and default settings apply, so there is no bypass.
       - Connect it with no allowed tools, attach an employee and seed an `access_refused` item for it.
       - On the server page, the list shows `get-sum` and `echo`. Choose `get-sum` and save.
       - After reload, the page shows `get-sum`.
       - `McpToolProxy.callTool` for that employee returns 42, as in `mcp-client-loop.postgres.e2e.test.ts`, and `echo` is still refused.
       - The seeded item is gone from Waiting on you.

4. **Attached tool server tools in the Capabilities window (T4).**
   - **API.** `GET /ui/api/agents/:id/capabilities` also returns `toolServers: [{ serverId, name, capability: { id, version } | null, tools: string[] }]` for each server attached to this employee. `capability` is null when the server has no allowed tools.
   - **Capabilities window.** `agent-setup-manager.tsx` shows a "Tool servers" group:
     - each attached server is one row, with its allowed tool names under it and a checkbox that grants or removes that server's capability for this employee only, saved through the existing `PUT /ui/api/agents/:id/capabilities`;
     - a server with no allowed tools shows "No tools allowed yet" and a link to its server page, with no checkbox.
     - Other capabilities stay in the existing list.
   - **Access tab.** The summary in `agent-access-tab.tsx` shows labels (`catalog.capabilities[].label`) in place of `id@version`.
   - **Proof (T4).** End-to-end test "an attached server's tools show in the employee's Capabilities window and can be switched off and on for that employee", in `console-mcp-allowed-tools.postgres.e2e.test.ts`.
     - Before tools are allowed, the row shows "No tools allowed yet" with the link.
     - After allowing `get-sum`, the row lists `get-sum` and is checked.
     - Switch it off and save. After reload it is off, and a second employee attached to the same server still has it.
     - Change the allowed tools again on the server page and check that it is still off for the first employee.
     - Switch it on again and check after reload.

5. **Delete with a confirmation naming employees (T5).**
   - **API.** `DELETE /ui/api/mcp-servers/:id` (administrator, re-authentication rule as the other mutations) calls a new `McpServerService.deleteServer`, which accepts an active or a disabled server.
     - A new `McpServerRepository.deleteServer`, in one transaction under `lockAgentMcpBindingSet` for each attached employee:
       1. disables each binding;
       2. finds every one of the server's catalog items by server id with T4's helper (the attachment capability and approved request capabilities for it), revokes every employee binding to them and disables the items;
       3. deletes the server row.
     - After that, the service writes a `delete` audit event. It survives because audit rows set the server to null.
     - The route calls `syncSettingsFromProjection`, so `settings.yaml` drops the server and its capabilities, and a restart cannot bring them back. Then it resolves every attention item for the server. A binding to one of these items that is still listed in settings, for example in a hand-edited file, follows T4's settings rule for non-active items: a warning, not a failed sync.
   - **Name reuse.** The name becomes free to use again. A new server with the same name does not inherit approvals reviewed for the old one. The old server's catalog items are disabled at delete, the new server has a new id, and the re-sync only ever turns on items keyed to the new id. The definition fingerprint does not protect this: it is checked only when a request is approved (`mcp-capability-source-bindings.ts:121`), not at runtime.
   - **Server page.** The Overview tab adds a "Delete server" button (danger style). The shared `confirm-dialog.tsx` titles it "Delete <name>?" and lists the attached employees by name ("Donna and Ravi will lose these tools"), or says "No employees use this server." The confirm button reads "Delete server". After a delete, the dialog closes, the list refreshes and a notice says "<name> deleted."
   - **Proof (T5).**
     - Postgres integration case in `apps/core/test/integration/mcp-server.postgres.integration.test.ts`, "deleting a server takes its tools away from every attached employee and frees the name": no active capability binding is left, the audit row is kept, and the old server's catalog items, including a seeded approved request capability for it, are disabled. Then a new server with the same name is connected with allowed tools and the same employee is attached: `resolveAgentToolRuntimePolicy` gives runtime access only from the new server's capability, never from the old request capability.
     - Postgres integration case in the same file, "deleting a server with an approved request capability keeps settings sync working". Seed an approved request capability binding for an attached employee, delete the server, then call the real `syncRuntimeSettingsFromProjection`, wired as in `employee-save-rollback.postgres.integration.test.ts:29,90`. Check that:
       - the sync succeeds;
       - the exported settings no longer list the server or either capability;
       - `SettingsDesiredStateService.reconcile` on settings that still name the old request capability returns no invalid references.
     - End-to-end test "deletes a tool server after a confirmation that names the employees who lose it", in the new `apps/core/test/e2e/console-mcp-delete.postgres.e2e.test.ts`. Two employees are attached. The dialog names both. Cancel keeps the server. Confirm removes it from the list after reload, and both employees' Access tabs no longer list it.

6. **Plain tool server errors (T5).**
   - **Mapper.** A new `apps/core/src/control/server/routes/browser-mcp-error-messages.ts` maps errors to `{ status, code, message }`, where the message is plain words plus the next step. It covers:
     - each `ApplicationError` code and known message from `McpServerService`, `mcp-server-policy.ts`, discovery and the binding routes: duplicate name, disabled name, not found, not active, invalid URL, private address, raw secret in config, bad tool pattern, unreachable server, login missing, too many employees.

     It replaces the catch-all in `browser-mcp-servers.ts`. Unknown errors become "Something went wrong with this tool server. Try again, and check Diagnostics if it keeps happening." Their detail goes to the log, never to the page.
   - **Messages.** Messages never contain ids, codes or class names. Examples:
     - "A tool server named cedar already exists. Open it from Tools, or choose another name."
     - "This server address is on a private network. Use a public address."
   - **Web.** `mcp-server-detail.tsx`, `mcp-connect-server-dialog.tsx` and `mcp-agent-attachments-dialog.tsx` show `error.message` as they do now. Remove any local fallback wording that repeats system text.
   - **Proof (T5).**
     - A unit table test `apps/core/test/unit/control/browser-mcp-error-messages.test.ts`: every mapped case, and that no message matches `/mcp:|[A-Z_]{6,}|Error/`.
     - End-to-end test "shows plain words and a next step when connecting, testing, attaching or deleting a tool server fails", in `console-mcp-delete.postgres.e2e.test.ts`. It covers a duplicate name on connect, testing a disabled server, attaching to a deleted server through a stale page, and deleting a server that is already gone. Each shows the mapped sentence and no `mcp:` id.

## Tasks

**T1 is done when**

- Refused owner-fixable tool requests, undelivered approval cards and the named internal errors each leave one open attention row. A repeat adds to its count, and the row reopens after it is resolved.
- The capability review posts only the neutral line in the chat. The agent's reject text has no setup details.

**T2 is done when**

- Missing tool server, skill, job and model logins each leave one open attention row with the login name and the next step. Storing the login or saving the model provider resolves the row.
- No chat message, tool result or agent guidance names the login or tells the person to use Credential Center.

**T3 is done when**

- Waiting on you lists open items with a next step, a fix link where there is one, and Dismiss. The sidebar and Overview show the open count to administrators only, and fixed or dismissed items drop off after reload.

**T4 is done when**

- The server page lists discovered tools, or explains why it cannot and takes typed names. Saving updates every attached employee without reattaching and never turns on a binding the owner switched off. Emptying stops every employee using the server's tools without losing their per-employee choice, and setting again restores access. Saving capabilities while a server is empty neither fails nor switches anything off. Settings sync and restart still succeed while a server is empty.
- The Capabilities window lists each attached server and its tools, with a per-employee switch.

**T5 is done when**

- A server can be deleted after a confirmation naming its employees. Their access goes first, settings no longer list the server, and settings sync still succeeds when the server had an approved request capability.
- Every tool server error in the Console is a plain sentence with a next step.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Record refused requests and failures | The `owner_attention_items` table, migration, `OwnerAttentionRepository` port and Postgres adapter, the attention kinds and next steps, and `OwnerAttentionService` (record with dedupe and redaction, resolve, dismiss, list, count). The typed `McpCapabilityRefusal`. Recording points (a), (b) and (g). `recordUndeliveredApprovalCards` wired in channel wiring. The neutral chat line and reject text in `ipc-admin-handlers.ts`. About 420 production lines and 380 test lines. | 2 | `apps/core/src/adapters/storage/postgres/schema/owner-attention.ts`, `apps/core/src/adapters/storage/postgres/schema/index.ts`, `apps/core/src/adapters/storage/postgres/schema/migrations/`, `apps/core/src/adapters/storage/postgres/repositories/owner-attention-repository.postgres.ts`, `apps/core/src/adapters/storage/postgres/repositories/domain-repositories.postgres.ts`, `apps/core/src/domain/ports/repositories.ts`, `apps/core/src/domain/attention/owner-attention.ts`, `apps/core/src/application/attention/owner-attention-service.ts`, `apps/core/src/application/mcp/mcp-capability-candidate.ts`, `apps/core/src/jobs/ipc-admin-handlers.ts`, `apps/core/src/jobs/ipc-request-only-capability-review.ts`, `apps/core/src/app/bootstrap/channel-wiring.ts` | New `apps/core/test/integration/owner-attention.postgres.integration.test.ts` (dedupe, reopen, resolve by prefix, dismiss and count per app, redaction); refusal cases in `apps/core/test/unit/application/mcp-capability-candidate.test.ts`; record, neutral reject and neutral line cases in `apps/core/test/unit/jobs/ipc-admin-handlers.test.ts`; wrapper cases in `apps/core/test/unit/bootstrap/channel-wiring.test.ts`; end-to-end "records a refused tool request for the owner and tells the chat nothing about why" and "records an approval card that could not be delivered and posts only the neutral line" (item 2) in the new `apps/core/test/e2e/owner-attention-chat.postgres.e2e.test.ts` | | yes | |
| T2 | Missing logins go to the owner, not the chat | The typed `MissingCapabilitySecretError` in place of the worded error and the regular expression. Recording points (c) to (f) with the `ownerAttention` options on `McpServerService`, `materializeSourceMcpCapabilities`, `McpToolProxy` and the job readiness service, passed by the run paths and the `mcp_list_tools` proxy. The `ownerAttention` recorder on `createAgentCredentialBroker`, passed in by `runtime-app.ts`. Resolve on secret set, on successful materialization and on model login save. The neutral wording in the shared messages, the job blocker, the skill install tool result and the agent guidance. About 400 production lines and 330 test lines. | 2 | `apps/core/src/application/mcp/mcp-server-materialization.ts`, `apps/core/src/application/mcp/mcp-server-service.ts`, `apps/core/src/application/mcp/mcp-tool-proxy-capabilities.ts`, `apps/core/src/application/mcp/mcp-tool-proxy.ts`, `apps/core/src/jobs/ipc-admin-handlers.ts`, `apps/core/src/runtime/agent-spawn.ts`, `apps/core/src/runtime/agent-inline.ts`, `apps/core/src/application/jobs/job-readiness-service.ts`, `apps/core/src/jobs/skill-install-assets.ts`, `apps/core/src/jobs/ipc-skill-permission-review.ts`, `apps/core/src/shared/user-visible-messages.ts`, `apps/core/src/runner/mcp/tools/service-formatters.ts`, `apps/core/src/shared/capability-guidance.ts`, `apps/core/src/application/agents/prompt-profile-defaults.ts`, `apps/core/src/application/capability-secrets/capability-secret-service.ts`, `apps/core/src/cli/credentials.ts`, `apps/core/src/adapters/credentials/agent-credential-broker-factory.ts`, `apps/core/src/app/bootstrap/runtime-app.ts`, `apps/core/src/control/server/routes/browser-model-providers.ts` | Wording and record cases in `apps/core/test/unit/application/mcp-server-service.test.ts`, `apps/core/test/unit/application/job-readiness-service.test.ts`, `apps/core/test/unit/jobs/ipc-skill-install-handlers.test.ts`, `apps/core/test/unit/jobs/ipc-skill-permission-review.test.ts`, `apps/core/test/unit/runner/mcp/locked-introspection.test.ts` and `apps/core/test/unit/shared/capability-guidance.test.ts`; a set-resolves case in the capability secret tests; a missing model login case (recorded as `credential_missing:model:<providerId>`) in `apps/core/test/unit/core/gantry-model-gateway.test.ts`; end-to-end "records a missing tool server login for the owner and keeps the login name out of the chat and the tool result" (item 2) in `apps/core/test/e2e/owner-attention-chat.postgres.e2e.test.ts` | T1 | yes | |
| T3 | Show it on Waiting on you | `GET /ui/api/attention` and dismiss in a new `browser-attention.ts`, dispatch and OpenAPI. `attention.open` in the navigation summary for administrators. A new `attention-queries.ts`. The reusable `AttentionItem` with `full` and `compact` variants. The "Needs your attention" panel on Waiting on you. The sidebar count and the Overview tile. About 340 production lines and 200 test lines. | 1 | `apps/core/src/control/server/routes/browser-attention.ts`, `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-navigation-summary.ts`, `apps/web/src/features/operations/attention-queries.ts`, `apps/web/src/features/operations/routes/attention-item.tsx`, `apps/web/src/features/operations/routes/interactions-route.tsx`, `apps/web/src/features/operations/routes/overview-route.tsx`, `apps/web/src/features/navigation/navigation-summary-query.ts`, `apps/web/src/app/app-navigation.tsx` | Attention count and administrator-only cases in `apps/core/test/unit/control/browser-navigation-summary.test.ts`; the new routes in `apps/core/test/unit/control/openapi.test.ts`; end-to-end "shows what an employee is stuck on with a link to the fix, counts it in the sidebar and Overview, and clears it when fixed or dismissed" (item 1) in the new `apps/core/test/e2e/console-waiting-on-you.postgres.e2e.test.ts` | T2 | yes | |
| T4 | Choose a tool server's tools and grant them per employee | `mcp-server-tool-discovery.ts` and the tools route. `McpServerService.updateAllowedTools` and `McpServerRepository.updateAllowedTools` with the re-sync rule in one transaction, then the audit, settings sync and attention resolve. The catalog-item rule in the attachment capability files. The runtime skips catalog items that are not active. One helper finds a non-active catalog item. Both capability save paths leave bindings to such items as stored and take them out of the selection before `resolveSelectedToolReferences`. The settings validator and reconcile treat a capability whose item is not active as inactive (warning, binding kept), not as an error. `toolServers` in the employee capabilities response. `mcp-allowed-tools-editor.tsx` on the server Overview tab. The "Tool servers" group in the Capabilities window. Labels in the Access summary. About 680 production lines and 540 test lines. | 3, 4 | `apps/core/src/application/mcp/mcp-server-tool-discovery.ts`, `apps/core/src/application/mcp/mcp-server-service.ts`, `apps/core/src/domain/ports/repositories.ts`, `apps/core/src/adapters/storage/postgres/repositories/mcp-server-repository.postgres.ts`, `apps/core/src/application/mcp/mcp-attachment-capability.ts`, `apps/core/src/adapters/storage/postgres/repositories/mcp-attachment-capability.postgres.ts`, `apps/core/src/application/agents/agent-tool-runtime-rules.ts`, `apps/core/src/application/agents/agent-capability-administration-service.ts`, `apps/core/src/application/agents/agent-access-document-replacement.ts`, `apps/core/src/domain/tools/agent-tool-catalog-references.ts`, `apps/core/src/config/settings/desired-state-capability-validation.ts`, `apps/core/src/config/settings/desired-state-capability-reconcile.ts`, `apps/core/src/control/server/routes/browser-mcp-servers.ts`, `apps/core/src/control/server/routes/browser-agents.ts`, `apps/web/src/features/operations/operations-queries.ts`, `apps/web/src/features/operations/routes/mcp-server-overview.tsx`, `apps/web/src/features/operations/routes/mcp-allowed-tools-editor.tsx`, `apps/web/src/features/operations/routes/mcp-server-detail.tsx`, `apps/web/src/features/agents/agents-queries.ts`, `apps/web/src/features/agents/components/agent-setup-manager.tsx`, `apps/web/src/features/agents/detail/tabs/agent-access-tab.tsx` | Re-sync cases (empty to set, set to wider, set to empty with no runtime access left, set-empty-set, switched-off binding stays off, detach then reattach) "emptying a server keeps settings sync working and keeps the employee's choice" (real `syncRuntimeSettingsFromProjection`) and "saving Capabilities while a server is empty keeps the binding" in `apps/core/test/integration/mcp-attachment-capability.postgres.integration.test.ts`; save-while-empty cases in `apps/core/test/unit/application/agent-capability-administration-service.test.ts`; `toolServers` shape in `apps/core/test/unit/control/server/browser-agents.test.ts`; end-to-end "the owner picks allowed tools from the server's tool list and an attached employee can call them without reattaching" (item 3) and "an attached server's tools show in the employee's Capabilities window and can be switched off and on for that employee" (item 4) in the new `apps/core/test/e2e/console-mcp-allowed-tools.postgres.e2e.test.ts` | T2 | yes | |
| T5 | Delete a tool server clearly, with plain errors | `McpServerRepository.deleteServer` (port and Postgres adapter). `McpServerService.deleteServer` with revoke first (revoking every binding to the server's catalog items and disabling them, found by id with T4's helper), audit, settings sync and attention resolve. The DELETE route. `browser-mcp-error-messages.ts` replacing the catch-all. The Delete button and confirmation naming employees. Plain error display in the server, connect and attach dialogs. About 320 production lines and 320 test lines. | 5, 6 | `apps/core/src/domain/ports/repositories.ts`, `apps/core/src/adapters/storage/postgres/repositories/mcp-server-repository.postgres.ts`, `apps/core/src/application/mcp/mcp-server-service.ts`, `apps/core/src/adapters/storage/postgres/repositories/mcp-attachment-capability.postgres.ts`, `apps/core/src/control/server/routes/browser-mcp-servers.ts`, `apps/core/src/control/server/routes/browser-mcp-error-messages.ts`, `apps/web/src/features/operations/routes/mcp-server-overview.tsx`, `apps/web/src/features/operations/routes/mcp-server-detail.tsx`, `apps/web/src/features/operations/routes/mcp-connect-server-dialog.tsx`, `apps/web/src/features/operations/routes/mcp-agent-attachments-dialog.tsx` | "deleting a server takes its tools away from every attached employee and frees the name" and "deleting a server with an approved request capability keeps settings sync working" (real `syncRuntimeSettingsFromProjection`) in `apps/core/test/integration/mcp-server.postgres.integration.test.ts`; new `apps/core/test/unit/control/browser-mcp-error-messages.test.ts`; end-to-end "deletes a tool server after a confirmation that names the employees who lose it" (item 5) and "shows plain words and a next step when connecting, testing, attaching or deleting a tool server fails" (item 6) in the new `apps/core/test/e2e/console-mcp-delete.postgres.e2e.test.ts` | T4 | yes | |

New moving parts: owner attention items table, port, adapter and service (1, 2); Console tool discovery for a server (3). No new package or service.

## Notes

- **Order.** T1 → T2 → T3 and T4 side by side → T5 after T4.
  - T2 waits for T1. It uses the store, and it changes `ipc-admin-handlers.ts` again.
  - T3 waits for T2, because its end-to-end case clears an item through the model login resolve that T2 adds. T3 owns the attention routes, the navigation summary and the new `attention-queries.ts`. It does not edit `operations-queries.ts`, which T4 owns.
  - T4 waits for T2. Both change `mcp-server-service.ts`, and T4 changes `domain/ports/repositories.ts` after T1.
  - T5 waits for T4. Both change `browser-mcp-servers.ts`, `mcp-server-service.ts`, `mcp-server-repository.postgres.ts`, `mcp-attachment-capability.postgres.ts` (T5 reuses T4's server catalog-item helper), `domain/ports/repositories.ts`, `mcp-server-overview.tsx` and `mcp-server-detail.tsx`.
  - T1 alone owns the migration folder and the schema index.
  - **Builds on the disabled-server fix.** The fix `fix/the-owner-can-disable-a-server-and-then` is in progress. Its Scope is `apps/core/src/config/settings/desired-state-capability-validation.ts` and `apps/core/test/integration/mcp-server.postgres.integration.test.ts`. It makes a reference to a disabled MCP server in `sources.mcp_servers` an inactive source, not an error, while a missing server still fails. T4 changes the same validator file and T5 the same test file, so T4 and T5 start only after that fix merges. T4's rule for non-active catalog items follows the same pattern and the same no-error shape that the fix lands: an existing but inactive item is warned about and kept, and a missing one is still an error. The fix branch has no code yet, so this plan names the pattern, not its lines.
  - **Files in three parts.** Two files are in three Scopes, and the parts change them strictly one after another, each adding its own separate piece:
    - `apps/core/src/application/mcp/mcp-server-service.ts`: T2 first (the typed missing-login check and the `ownerAttention` option in `materializeForAgent`), then T4 (`updateAllowedTools`), then T5 (`deleteServer`).
    - `apps/core/src/domain/ports/repositories.ts`: T1 first (`OwnerAttentionRepository`), then T4 (`McpServerRepository.updateAllowedTools`), then T5 (`McpServerRepository.deleteServer`).
    - T4 waits for T2, which waits for T1, and T5 waits for T4. No part starts on these files before the earlier one merges.
- **Proof.**
  - End-to-end tests run nightly. The named cases in `apps/core/test/e2e/` are the proof for review.
  - Postgres integration tests (`owner-attention`, `mcp-attachment-capability`, `mcp-server`) run in pull request CI and prove the storage contracts.
  - No live Slack or Telegram checks.
- Ruling: the attention store is its own table, not more rows in `pending_access_requests` - refusals happen before any request row exists, the pending rows expire after 24 hours, and attention items need dedupe, count and dismiss.
- Ruling: only the listed recording points record - "internal errors" means the three named catches, so the table does not become a second log. More points can be added later with the same service.
- Ruling: refusals are detected with a typed `McpCapabilityRefusal` raised in `buildReviewedMcpCapabilityCandidate` before the shared `normalizeMcpToolScope` - the server id is needed for the dedupe key and the auto-resolve, and the shared scope function has other callers.
- Ruling: undelivered cards are recorded once, by wrapping the requester in `channel-wiring.ts` - every channel approval card goes through `createPermissionApprovalRequester`, so one point covers capability, tool server and per-call cards. The wrapper stays in the application layer, and the channel module does not import storage.
- Ruling: summaries and next steps come from host templates, and the agent's reason is stored redacted and capped in the detail - the agent's text is untrusted. Fix links are built by the server from the item's kind and ids, never from agent text.
- Ruling: the host's own chat messages from the capability review become the one neutral line, the same wording as the in-progress fix - Done-when 2 depends on these lines, and that fix does not cover `ipc-admin-handlers.ts`. No ATTN-1 part touches that fix's 10 files.
- Ruling: missing-login messages lose the login name and "Credential Center", and the owner item carries both - this is the coordinator's addition, following the owner's rule that setup gaps never go to the chat. Approval cards for approvers keep their credential note: `ipc-skill-permission-review.ts:349` and `channels/permission-tool-input-format.ts:477`. Approvers act on those cards, and the owner bullet says cards stay.
- Ruling: a missing skill, job or tool server login shows the `gantry credentials access set <NAME>` command, not a Console link - the Console has no screen to enter these secrets. Building one is a new security surface for secret entry and belongs in its own story. The model login links to Model providers, which exists.
- Ruling: the missing-login check uses a typed `MissingCapabilitySecretError` in place of the regular expression in `materializeForAgent` - the neutral wording would no longer match the expression, and a type cannot drift.
- Ruling: Console discovery uses the runtime's own client path with the transport and public-address checks and the configured egress denylist, and borrows the first attached employee's credentials when the server needs a login - credentials are resolved per employee. `stdio_template` cannot run in the control process. In both cases the owner types the names. The call goes only to the server's own endpoint, which the runtime already calls.
- Ruling: the server's allowed patterns turn its capability on or off at the catalog item, and an employee binding's status records only the owner's choice and attach or detach - today an untick and an empty server store the same `disabled`. A rule based on bindings would either undo the owner's switch on the next save, or leave employees without tools after set → empty → set.
- Ruling: emptying a server is enforced at runtime by one check in `projectAgentToolRuntimePolicy` that skips catalog items that are not active, plus disabling all of the server's catalog items, found by server id (its attachment capability and approved request capabilities) - this is the smallest safe option. Switching bindings off instead would need a new stored field to remember the owner's per-employee choice, and the read rules forbid a new column here. The check changes nothing for today's data, because no code writes a non-active catalog status yet. Approved request capabilities are included because an empty server pattern list means "no narrowing" at runtime, so they would keep working otherwise.
- Ruling: both capability save paths leave a binding to a non-active catalog item exactly as stored, and take such entries out of `input.capabilities` before `resolveSelectedToolReferences` - otherwise a Capabilities save while a server is empty would switch the employee's tools off for good, or fail with "Unknown semantic capability" in `resolveSelectedToolReferences`, which checks active catalog definitions only. That function is the first gate, before `ensureAgentToolCatalogItem` and `requireSelectableTools`.
- Ruling: settings treat a capability whose catalog item exists but is not active as inactive (warning, binding kept), not as an error. Export keeps writing it, the validator adds no error, and the reconcile keeps the binding without calling `ensureAgentToolCatalogItem` - otherwise every `syncSettingsFromProjection` and every file-authority startup fails after a server is emptied, because the reconcile applies nothing when any reference is invalid. Dropping the reference instead would switch the binding off and lose the owner's choice. A warning in `partitionStoredRuleCapabilityErrors` is not enough, because the reconcile still skips everything. A capability with no catalog item at all stays a hard error. This mirrors the MCP source skip in the reconcile and the disabled-server fix.
- Ruling: deleting a server revokes every employee binding to the server's catalog items, the attachment capability and approved request capabilities alike - the server is gone and a new server with the same name inherits nothing, so there is no per-employee choice left to keep. This matches the T5 integration case's existing check that no active capability binding is left.
- Ruling: `mcp-server-service.ts` and `domain/ports/repositories.ts` stay in three Scopes with a strict order (T1 → T2 → T4 → T5) - each part adds a separate method, so there is no single shared change to move into a first part. Moving T4's and T5's service and port methods earlier would pull their storage work and tests into T2 or T1 and make those parts much larger.
- Cold read round 1, finding 1 (emptying allowed tools leaves employees able to call them): Disposition: cut - fixed by the runtime check, the id-keyed catalog-item rule and the save-path rule in item 3, with the files and tests in T4's Scope and Tests; the "from set to empty" case now checks that no runtime access is left.
- Cold read round 1, finding 2 (missing model login not wired or tested): Disposition: cut - fixed by adding `runtime-app.ts` to T2's Scope to pass the recorder into `createAgentCredentialBroker`, and a `gantry-model-gateway.test.ts` case proving the `credential_missing:model:<providerId>` item.
- Cold read round 2, finding 3 (settings sync fails after emptying or deleting a server): Disposition: cut - fixed by the settings rule for non-active items in item 3 (export unchanged, validator warns, reconcile keeps the binding, a missing item stays fatal), the delete revoking every binding to the server's items, `domain/tools/agent-tool-catalog-references.ts`, `desired-state-capability-validation.ts` and `desired-state-capability-reconcile.ts` in T4's Scope, and two Postgres integration cases with the real `syncRuntimeSettingsFromProjection` (empty a server in T4, delete a server with an approved request capability in T5).
- Cold read round 2, finding 4 (advisory, wrong first gate in the save-path rule): Disposition: cut - the rule now takes non-active entries that have an active binding out of `input.capabilities` before `resolveSelectedToolReferences` and passes their bindings to the repository unchanged and active, the "What is there today" text names that function as the first gate, and the Postgres case "saving Capabilities while a server is empty keeps the binding" in T4 proves it.
- Ruling: the allowed-tools write and the re-sync share one transaction in the repository - `McpServerService` has no database handle, and the bind path already keeps its lock work in the adapter.
- Ruling: Done-when 4 lists attached servers as one capability per server, with its tools shown under it - the attachment capability is one catalog item per server today. Per-employee lists of single tools would need a new capability shape and are not in this story.
- Ruling: deleting a server revokes first, then deletes, then syncs settings - the binding cascade alone would leave the capability bindings active, because the sync joins through bindings. Approvals reviewed for the old server are not inherited by a new one with the same name, because the delete disables every catalog item keyed to the old server id and nothing turns them on again. The fingerprint is checked only at approval, so it cannot do this. T5's integration test pins this.
- Ruling: the connect dialog keeps its Advanced allowed tools field - it still helps when adding a server whose tools you know. The server page is now the place to change them.
- Ruling: Waiting on you keeps one page with two panels (attention items above questions) - the sidebar item and route stay the same, and the owner asked for one place in the Console.
- Ruling: tests seed items through `OwnerAttentionService.record` in T3 and T4 - the T1 and T2 end-to-end cases prove the real recording entry points, and the review rules ask for one owner test per behaviour.

| Part | Production files | Estimated changed lines | New test lines included |
|---|---|---|---|
| T1 | 12 | 420 | 380 |
| T2 | 19 | 400 | 330 |
| T3 | 10 | 340 | 200 |
| T4 | 21 | 680 | 540 |
| T5 | 10 | 320 | 320 |
