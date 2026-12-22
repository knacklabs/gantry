# Owners see and fix what their AI employees get stuck on, and can manage tool servers fully

4 parts · Risks: deleting a tool server · New moving parts: owner attention items table

## What changes for you

- When an AI employee cannot do something (a refused access request, an approval card that could not be delivered, a missing login, or an internal error), Gantry records it and shows it on the Console Waiting on you page instead of telling the chat user.
- The sidebar shows a count of open items on Waiting on you, and Overview shows a tile for them; each item links to the screen where the owner fixes it and clears when fixed or dismissed.
- In the chat, the person sees at most one short line, "I cannot do that yet, I have let the team know." They never see the reason, server names or setup steps.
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

- Deleting a tool server cannot be undone. The confirmation names every employee that loses it. Gantry takes their access away before it removes the server, so no employee keeps tools from a deleted server. The new table is added with no change to existing data.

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
  - `completeMcpPermissionReview` handles a delivery failure at `:730` through `rejectMcpRequestFromPermission`. `requestMcpServerHandler` has its own catch at `:293-301`.
- **A fix already in progress.** The fix `fix/when-an-ai-employee-hits-an-access-or-se` rewords the agent's guidance in 10 files. Its scope is `prompt-profile-service.ts`, `ipc-admin-authorization.ts`, `runner/mcp/context.ts`, `runner/mcp/tools/{admin-permissions,service-browser-guidance,service,settings}.ts` and three unit tests. `ipc-admin-handlers.ts` is not in it. No ATTN-1 part touches those 10 files.
- **Waiting on you.** It shows only questions. The page is `apps/web/src/features/operations/routes/interactions-route.tsx`, which uses `questionsQuery` → `GET /ui/api/questions` (`apps/core/src/control/server/routes/browser-questions.ts`).
  - The sidebar counts come from `GET /ui/api/navigation-summary` (`browser-navigation-summary.ts`), shown by `navigationCountDetails` in `apps/web/src/app/app-navigation.tsx`.
  - Overview has three `MetricTile`s (`overview-route.tsx:33-65`).
- **Allowed tools.** They can be set only when a server is added, under Advanced (`mcp-connect-server-dialog.tsx:278-292`).
  - `browser-mcp-servers.ts` has connect, bulk attach, test, disable, reconnect and per-employee binding routes. It has no update and no delete.
  - `McpServerService` (`apps/core/src/application/mcp/mcp-server-service.ts`) has no update and no delete either.
  - `testServer` says "It did not contact the server or discover tools".
  - Tool discovery exists only in the runtime proxy: `McpToolProxy.listTools` → `fetchAndCacheInventory` → `connectMcpToolProxyClient` + `fetchMcpToolListPages`. It needs an employee binding and that employee's credentials (`resolveMcpCredentialEnvForAgent`; see `mcpCapabilityDriftDiagnostics` in `routes/mcp-servers.ts:366`).
- **Capabilities.** `grantMcpServerCapability` (`apps/core/src/application/mcp/mcp-attachment-capability.ts`) returns early when `allowedToolPatterns` is empty. So a server added without allowed tools never gets a catalog capability, and the Capabilities window (`agent-setup-manager.tsx`, fed by `GET /ui/api/agents/:id/capabilities` in `browser-agents.ts:261`) has nothing to list. That is the cause of the owner's "capabilities do not list".
  - The Access tab summary shows raw `id@version` (`agent-access-tab.tsx:105`).
  - `grantMcpServerCapability` also returns early when the employee's binding is already active. `syncMcpAttachmentCapabilities` grants only to servers named in `grantServerIds`.
- **Deleting a server.**
  - Employee bindings cascade when a server is deleted (`schema/mcp-servers.ts:76`), and audit rows set the server to null (`:118`).
  - After a delete, `syncMcpAttachmentCapabilities` joins through bindings and finds no rows. So a plain delete would leave the `tool:capability:mcp.<name>.<hash>` employee bindings active.
- **Errors.** The catch-all in `browser-mcp-servers.ts:394-401` sends `error.message` with code `INVALID_REQUEST`. The messages contain ids like `mcp:<uuid>` and wording like "Only active MCP servers can be disabled".

1. **Waiting on you shows stuck items (T2, built on T1's store).**
   - **Browser API (T2).** `GET /ui/api/attention` returns open items, newest `lastSeenAt` first: `{ items: [{ id, kind, summary, employee: { id, name } | null, count, firstSeenAt, lastSeenAt, fix: { label, to, search? } }] }`.
     - It is administrator only. Use the same `agents:admin` check as the navigation summary.
     - `POST /ui/api/attention/:id/dismiss` uses `requireBrowserMutationSession` (CSRF and origin). It refuses an id from another app with 404.
     - Put both in a new `browser-attention.ts`, dispatch them in `browser-route-dispatch.ts` and document them in `openapi.ts`, as `/ui/api/questions` is.
   - **The fix link is built on the server from the item's kind and detail, never from text the agent supplied:**
     - a refused tool server request goes to the Tools server page (`/mcp-servers` with the server dialog open, using the existing dialog search parameter);
     - a missing tool server login goes to the same server page;
     - a missing model login goes to `/providers`;
     - an undelivered approval card goes to the employee's Approvals tab;
     - an internal error goes to `/diagnostics`.
   - **Waiting on you page (T2).** Above the questions, a "Needs your attention" panel lists the items. Each item shows:
     - the plain summary;
     - the employee name;
     - "Seen 3 times" when the count is more than 1;
     - the last time it was seen;
     - the fix link button;
     - a Dismiss button.

     Loading, empty ("Nothing is stuck right now") and error states use `PageState` and `Skeleton`, like the questions panel. The rows are a reusable `AttentionItem` with `compact` and `full` variants: `full` for this page, `compact` for the Overview tile list if it is needed. Render the summary and detail as text only.
   - **Sidebar and Overview (T2).** The navigation summary adds `attention: { open }` in the administrator branch only. `navigationCountDetails` shows it on Waiting on you, and the label reads "N need you" or similar. Overview adds a fourth `MetricTile`, "Needs your attention", that links to `/interactions`. The questions tile stays.
   - **Clearing.** An item resolves by itself when its fix happens. Resolving goes through `OwnerAttentionService.resolve(appId, dedupeKey prefix)`:
     - saving or enabling a model login for a provider resolves the missing model login items (T1, in `browser-model-providers.ts`);
     - saving allowed tools on a server resolves the refused requests for that server (T3);
     - deleting a server resolves every item for it (T4);
     - a missing tool server login resolves on the next successful materialization of that server for that employee (T1);
     - an undelivered approval card resolves when the next card for that employee is delivered (T1);
     - an internal error resolves only when dismissed.
   - **Proof (T2).** End-to-end test "shows what an employee is stuck on with a link to the fix, counts it in the sidebar and Overview, and clears it when fixed or dismissed", in the new `apps/core/test/e2e/console-waiting-on-you.postgres.e2e.test.ts` (signed-in Console Playwright harness, as in `console-mcp-browse.postgres.e2e.test.ts`).
     - Seed a missing model login item and an internal error item through `OwnerAttentionService.record`. That is the same call the recording points use, and T1's end-to-end test proves the recording points.
     - Check the sidebar count (2), the Overview tile (2), both rows and the fix link going to `/providers`.
     - Save a model login on that page and check that the item is gone after reload and the count is 1.
     - Dismiss the other item and check that the count is gone after reload.
     - Check that a non-administrator session gets 403 from `GET /ui/api/attention` and no `attention` in the navigation summary.

2. **The chat user never gets refusal or setup details (T1).**
   - **Store.**
     - **Table.** A new table `owner_attention_items` holds:
       - `id`, `app_id` (references apps, cascade), `kind` and `agent_id` (nullable, no foreign key, so the item outlives a deleted employee and shows "Deleted employee");
       - `conversation_id` (nullable), `summary` (text) and `detail_json` (jsonb);
       - `status` (`open | resolved | dismissed`), `dedupe_key`, `count`, `created_at`, `last_seen_at` and `resolved_at` (nullable).
       - A unique index on (`app_id`, `dedupe_key`), and an index on (`app_id`, `status`, `last_seen_at`).
       - Make the Drizzle migration with the repo's generator, like `20261215084206_damp_talos.sql`.
     - **Repository port.** `OwnerAttentionRepository` in `apps/core/src/domain/ports/repositories.ts` has `record`, `listOpen`, `countOpen`, `dismiss`, `resolveByKeyPrefix`.
       - `record` is one upsert. While the row is open, it adds 1 to `count`, sets `last_seen_at` and refreshes summary and detail.
       - When the row is resolved or dismissed, `record` reopens it with `count = 1`.
     - **Adapter and types.** The Postgres adapter is `owner-attention-repository.postgres.ts`, registered in `domain-repositories.postgres.ts`. The kinds and fix targets are in a new `apps/core/src/domain/attention/owner-attention.ts`.
     - **Service.** `OwnerAttentionService` (`apps/core/src/application/attention/owner-attention-service.ts`) builds the plain summary from a host template for each kind. Examples:
       - "Donna asked to use DeepWiki tools, but DeepWiki has no tools allowed yet."
       - "Donna's approval card could not be sent to the chat."

       It runs summary and detail through `redactSensitiveText`. The agent's `reason` is kept only in `detail_json.reason`, capped at 500 characters. Recording never throws to the caller: on a failure it logs a warning, like the pending-access insert does.
   - **The recording points. These are the only recording points:**
     - **(a) A refused tool request** (`access_refused`).
       - `buildReviewedMcpCapabilityCandidate` checks the owner-fixable cases first and throws a typed `McpCapabilityRefusal { reason: 'server_not_attached' | 'no_allowed_tools' | 'tool_not_allowed', serverId?, serverName, tools }`. This runs before it calls `normalizeMcpToolScope`, which is shared and does not change.
       - The handler at `:332` records the refusal with dedupe key `access_refused:<agentId>:<serverId or name>:<reason>`.
       - The catalog conflict at `:338` and the missing approval surface at `:209` and `:327` are recorded too.
       - Plain input errors that the agent can correct stay as they are and are not recorded. Examples: missing fields, bad patterns.
     - **(b) An undelivered approval card** (`approval_not_delivered`), at `:559` and `:730`. The key is `approval_not_delivered:<agentId>`. The next delivered card for that employee resolves it.
     - **(c) A missing tool server login** (`credential_missing`). This is the "Missing Gantry Credential" `continue` branch in `McpServerService.materializeForAgent`.
       - It records through an optional `ownerAttention` constructor option, passed from `runtime/agent-spawn.ts:374` and `runtime/agent-inline.ts:590` only.
       - Its key is `credential_missing:mcp:<agentId>:<serverId>`.
       - A successful materialization of that pair resolves it.
     - **(d) A missing model login** (`credential_missing`). The model gateway's `credential_missing` outcome is recorded by wrapping the `audit` callback in `apps/core/src/adapters/credentials/agent-credential-broker-factory.ts`, so `gantry-model-gateway.ts` does not change. The key is `credential_missing:model:<providerId>`.
     - **(e) An internal error** (`internal_error`). These are the catch in `startRequestOnlyCapabilityReview` (`:641`) when the cause is not (b), the catch in `requestMcpServerHandler` (`:293`) and the catch in `startMcpPermissionReview`. The key is `internal_error:<agentId>:<toolName>`.
   - **What the chat and the agent get.**
     - In `startRequestOnlyCapabilityReview`, both the "Not approved… Reason…" text and the catch text become the one neutral line "I cannot do that yet, I have let the team know." This is the same wording the fix tells the agent to use.
     - Nothing else from the review is posted in the chat.
     - At a recorded refusal, the reject text returned to the agent says that the request needs the owner, that the owner has been told in the Console, and that the agent should tell the person only that it cannot do this yet. It has no server names, patterns or setup steps.
     - The reject codes stay as they are.
   - **Proof (T1).**
     - Postgres integration test `apps/core/test/integration/owner-attention.postgres.integration.test.ts`:
       - the count goes up and last seen moves on a repeat;
       - an item reopens with count 1 after it is resolved or dismissed;
       - resolve by key prefix touches only matching open rows in one app;
       - dismiss is limited to its app;
       - `countOpen` counts per app;
       - redaction removes secret-like text.
     - Unit cases in `apps/core/test/unit/application/mcp-capability-candidate.test.ts`: the typed refusal for each of the three reasons.
     - Unit cases in `apps/core/test/unit/jobs/ipc-admin-handlers.test.ts`:
       - a refusal records and returns the neutral reject;
       - an input error neither records nor changes;
       - a delivery failure records and posts only the neutral line.
     - End-to-end test in the new `apps/core/test/e2e/owner-attention-chat.postgres.e2e.test.ts`. It uses the `permission-prompt-shape.postgres.e2e.test.ts` pattern: the real agent Gantry tool server over IPC, with Telegram's Bot API as the only fake.
       - "records a refused tool request for the owner and tells the chat nothing about why": a server with no allowed tools is attached to the employee. Its `request_access` `mcp_capability` call gets the neutral reject. The Telegram fake has no message naming the server, "reviewed tools", "approver" or "admin". One open `access_refused` row exists with the server id. A second identical call leaves one row with count 2.
       - "records an approval card that could not be delivered and posts only the neutral line": the Telegram `sendMessage` for the card fails. An `approval_not_delivered` row exists. The chat gets at most "I cannot do that yet, I have let the team know."

3. **Allowed tools can be changed after adding (T3).**
   - **Discovery.** `GET /ui/api/mcp-servers/:id/tools` returns `{ status: 'listed' | 'needs_login' | 'local_process' | 'unreachable', tools: [{ name, description? }], truncated }`.
     - A new `apps/core/src/application/mcp/mcp-server-tool-discovery.ts` lists the server's tools whatever its allowed patterns are. It uses the same path as the runtime: `assertRemoteMcpDestinationPublic`, the egress denylist, `connectMcpToolProxyClient` and `fetchMcpToolListPages`, with its page and size limits.
     - When the server has credential refs, it uses the credentials of the first active attached employee (`resolveMcpCredentialEnvForAgent`). If no employee is attached, it returns `needs_login`.
     - `stdio_template` returns `local_process`.
     - Cache it for 60 seconds per server, like `CachedMcpInventory`.
   - **Saving.** `PUT /ui/api/mcp-servers/:id/allowed-tools` with `{ allowedToolPatterns: string[] }` (exact names or trailing-star patterns, checked with `validateToolPatternPolicy`) calls a new `McpServerService.updateAllowedTools`. It:
     - saves the definition with a new `updatedAt`;
     - writes an `update_allowed_tools` audit event;
     - re-syncs attachment capabilities for every active attached employee in one transaction under `lockAgentMcpBindingSet`;
     - calls `ctx.syncSettingsFromProjection(appId)`;
     - resolves `access_refused:*:<serverId>:*` attention items.
   - **The re-sync rule** (`mcp-attachment-capability.postgres.ts` and `mcp-attachment-capability.ts`):
     - it rewrites the server capability's catalog definition with the new patterns;
     - it creates the employee binding only for employees that have never had one;
     - it never turns on again a binding the owner switched off in the Capabilities window;
     - when the patterns become empty, it revokes as today.

     Check whether `ensureAgentToolCatalogItem` already rewrites a changed definition (`catalogToolMatchesSemanticCapability` → `saveSemanticCapabilityTool`). If it does not, add the rewrite.
   - **Live refresh.** Running employees pick up the change through the same settings projection and live refresh as attach does (b98aa82df). The web invalidates the server, the capabilities and the workflow map queries.
   - **Server page.** On the Overview tab, "Allowed tool names" becomes an "Allowed tools" section with an Edit button. The new `mcp-allowed-tools-editor.tsx` shows:
     - the discovered tools as a searchable checkbox list with descriptions;
     - a "Type tool names" text box, the only input for `needs_login` and `local_process`, with a one-line reason;
     - Save and Cancel.

     The text "All discovered tools are visible…" is replaced with "No tools allowed yet. Employees cannot use this server until you choose tools." The Advanced field in the connect dialog stays.
   - **Proof (T3).**
     - Postgres integration cases in `apps/core/test/integration/mcp-attachment-capability.postgres.integration.test.ts`:
       - from empty to set, an attached employee gets the capability;
       - from set to wider, the catalog definition has the new patterns and no second binding is made;
       - from set to empty, the binding is revoked;
       - a binding the owner switched off stays off after an update.
     - End-to-end test "the owner picks allowed tools from the server's tool list and an attached employee can call them without reattaching" in the new `apps/core/test/e2e/console-mcp-allowed-tools.postgres.e2e.test.ts`.
       - The only edge fake is the `startMcpTestServer` fixture on 127.0.0.1, as in `mcp-client-loop.postgres.e2e.test.ts`.
       - Connect it with no allowed tools, attach an employee and seed an `access_refused` item for it.
       - On the server page, the list shows `get-sum` and `echo`. Choose `get-sum` and save.
       - After reload, the page shows `get-sum`.
       - `McpToolProxy.callTool` for that employee returns 42, and `echo` is still refused.
       - The seeded item is gone from Waiting on you.

4. **Attached tool server tools in the Capabilities window (T3).**
   - **API.** `GET /ui/api/agents/:id/capabilities` also returns `toolServers: [{ serverId, name, capability: { id, version } | null, tools: string[] }]` for each server attached to this employee. `capability` is null when the server has no allowed tools.
   - **Capabilities window.** `agent-setup-manager.tsx` shows a "Tool servers" group:
     - each attached server is one row, with its allowed tool names under it and a checkbox that grants or removes that server's capability for this employee only, saved through the existing `PUT /ui/api/agents/:id/capabilities`;
     - a server with no allowed tools shows "No tools allowed yet" and a link to its server page, with no checkbox.
     - Other capabilities stay in the existing list.
   - **Access tab.** The summary in `agent-access-tab.tsx` shows labels (`catalog.capabilities[].label`) in place of `id@version`.
   - **Proof (T3).** End-to-end test "an attached server's tools show in the employee's Capabilities window and can be switched off and on for that employee", in `console-mcp-allowed-tools.postgres.e2e.test.ts`.
     - Before tools are allowed, the row shows "No tools allowed yet" with the link.
     - After allowing `get-sum`, the row lists `get-sum` and is checked.
     - Switch it off and save. After reload it is off, and a second employee attached to the same server still has it.
     - Switch it on again and check after reload.

5. **Delete with a confirmation naming employees (T4).**
   - **API.** `DELETE /ui/api/mcp-servers/:id` (administrator, re-authentication rule as the other mutations) calls a new `McpServerService.deleteServer`. It accepts an active or a disabled server. In one transaction under `lockAgentMcpBindingSet` for each attached employee, it:
     1. disables each binding;
     2. revokes the attachment capabilities (`syncMcpAttachmentCapabilities`);
     3. writes a `delete` audit event, which survives because audit rows set the server to null;
     4. deletes the server row through a new `McpServerRepository.deleteServer`.

     Then it calls `syncSettingsFromProjection`, so `settings.yaml` drops the server and a restart cannot bring it back. Then it resolves every attention item for the server.
   - **Name reuse.** The name becomes free to use again. A new server with the same name does not inherit approvals reviewed for the old one: `mcpServerDefinitionFingerprint` differs.
   - **Server page.** The Overview tab adds a "Delete server" button (danger style). The shared `confirm-dialog.tsx` titles it "Delete <name>?" and lists the attached employees by name ("Donna and Ravi will lose these tools"), or says "No employees use this server." The confirm button reads "Delete server". After a delete, the dialog closes, the list refreshes and a notice says "<name> deleted."
   - **Proof (T4).**
     - Postgres integration case in `apps/core/test/integration/mcp-server.postgres.integration.test.ts`, "deleting a server takes its tools away from every attached employee and frees the name": no active capability binding is left, the audit row is kept, and a new server with the same name can be connected without inheriting the old approvals.
     - End-to-end test "deletes a tool server after a confirmation that names the employees who lose it", in the new `apps/core/test/e2e/console-mcp-delete.postgres.e2e.test.ts`. Two employees are attached. The dialog names both. Cancel keeps the server. Confirm removes it from the list after reload, and both employees' Access tabs no longer list it.

6. **Plain tool server errors (T4).**
   - **Mapper.** A new `apps/core/src/control/server/routes/browser-mcp-error-messages.ts` maps errors to `{ status, code, message }`, where the message is plain words plus the next step. It covers:
     - each `ApplicationError` code and known message from `McpServerService`, `mcp-server-policy.ts`, discovery and the binding routes: duplicate name, disabled name, not found, not active, invalid URL, private address, raw secret in config, bad tool pattern, unreachable server, login missing, too many employees.

     It replaces the catch-all in `browser-mcp-servers.ts`. Unknown errors become "Something went wrong with this tool server. Try again, and check Diagnostics if it keeps happening." Their detail goes to the log, never to the page.
   - **Messages.** Messages never contain ids, codes or class names. Examples:
     - "A tool server named cedar already exists. Open it from Tools, or choose another name."
     - "This server address is on a private network. Use a public address."
   - **Web.** `mcp-server-detail.tsx`, `mcp-connect-server-dialog.tsx` and `mcp-agent-attachments-dialog.tsx` show `error.message` as they do now. Remove any local fallback wording that repeats system text.
   - **Proof (T4).**
     - A unit table test `apps/core/test/unit/control/browser-mcp-error-messages.test.ts`: every mapped case, and that no message matches `/mcp:|[A-Z_]{6,}|Error/`.
     - End-to-end test "shows plain words and a next step when connecting, testing, attaching or deleting a tool server fails", in `console-mcp-delete.postgres.e2e.test.ts`. It covers a duplicate name on connect, testing a disabled server, attaching to a deleted server through a stale page, and deleting a server that is already gone. Each shows the mapped sentence and no `mcp:` id.

## Tasks

**T1 is done when**

- Refused owner-fixable requests, undelivered approval cards, missing tool server and model logins, and the named internal errors each leave one open attention row. A repeat adds to its count, and the row reopens after it is resolved.
- The chat gets nothing from these paths except the neutral line. The agent's reject text has no setup details.
- A model login save resolves missing model login items.

**T2 is done when**

- Waiting on you lists open items with a fix link and Dismiss. The sidebar and Overview show the open count to administrators only, and fixed or dismissed items drop off after reload.

**T3 is done when**

- The server page lists discovered tools, or explains why it cannot and takes typed names. Saving updates every attached employee without reattaching and never turns on again a binding the owner switched off.
- The Capabilities window lists each attached server and its tools, with a per-employee switch.

**T4 is done when**

- A server can be deleted after a confirmation naming its employees. Their access goes first, and settings no longer list the server.
- Every tool server error in the Console is a plain sentence with a next step.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Record what employees get stuck on | The `owner_attention_items` table, migration, `OwnerAttentionRepository` port and Postgres adapter, the attention kinds, and `OwnerAttentionService` (record with dedupe and redaction, resolve, dismiss, list, count). The typed `McpCapabilityRefusal`. The five recording points. The neutral chat line and reject text in `ipc-admin-handlers.ts`. The missing tool server login record and resolve through an optional `McpServerService` option passed by the two run paths. The model gateway record by wrapping `audit` in the broker factory. Resolve on model login save. About 450 production lines and 380 test lines. | 2 | `apps/core/src/adapters/storage/postgres/schema/owner-attention.ts`, `apps/core/src/adapters/storage/postgres/schema/index.ts`, `apps/core/src/adapters/storage/postgres/schema/migrations/`, `apps/core/src/adapters/storage/postgres/repositories/owner-attention-repository.postgres.ts`, `apps/core/src/adapters/storage/postgres/repositories/domain-repositories.postgres.ts`, `apps/core/src/domain/ports/repositories.ts`, `apps/core/src/domain/attention/owner-attention.ts`, `apps/core/src/application/attention/owner-attention-service.ts`, `apps/core/src/application/mcp/mcp-capability-candidate.ts`, `apps/core/src/jobs/ipc-admin-handlers.ts`, `apps/core/src/jobs/ipc-request-only-capability-review.ts`, `apps/core/src/application/mcp/mcp-server-service.ts`, `apps/core/src/runtime/agent-spawn.ts`, `apps/core/src/runtime/agent-inline.ts`, `apps/core/src/adapters/credentials/agent-credential-broker-factory.ts`, `apps/core/src/control/server/routes/browser-model-providers.ts` | New `apps/core/test/integration/owner-attention.postgres.integration.test.ts` (dedupe, reopen, resolve by prefix, dismiss and count per app, redaction); refusal cases in `apps/core/test/unit/application/mcp-capability-candidate.test.ts`; record, neutral reject and neutral line cases in `apps/core/test/unit/jobs/ipc-admin-handlers.test.ts`; end-to-end "records a refused tool request for the owner and tells the chat nothing about why" and "records an approval card that could not be delivered and posts only the neutral line" (item 2) in the new `apps/core/test/e2e/owner-attention-chat.postgres.e2e.test.ts` | | yes | |
| T2 | Show it on Waiting on you | `GET /ui/api/attention` and dismiss in a new `browser-attention.ts`, dispatch and OpenAPI. `attention.open` in the navigation summary for administrators. A new `attention-queries.ts`. The reusable `AttentionItem` with `full` and `compact` variants. The "Needs your attention" panel on Waiting on you. The sidebar count and the Overview tile. About 330 production lines and 200 test lines. | 1 | `apps/core/src/control/server/routes/browser-attention.ts`, `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/src/control/server/routes/browser-navigation-summary.ts`, `apps/web/src/features/operations/attention-queries.ts`, `apps/web/src/features/operations/routes/attention-item.tsx`, `apps/web/src/features/operations/routes/interactions-route.tsx`, `apps/web/src/features/operations/routes/overview-route.tsx`, `apps/web/src/features/navigation/navigation-summary-query.ts`, `apps/web/src/app/app-navigation.tsx` | Attention count and administrator-only cases in `apps/core/test/unit/control/browser-navigation-summary.test.ts`; the new routes in `apps/core/test/unit/control/openapi.test.ts`; end-to-end "shows what an employee is stuck on with a link to the fix, counts it in the sidebar and Overview, and clears it when fixed or dismissed" (item 1) in the new `apps/core/test/e2e/console-waiting-on-you.postgres.e2e.test.ts` | T1 | yes | |
| T3 | Choose a tool server's tools and grant them per employee | `mcp-server-tool-discovery.ts` and the tools route. `McpServerService.updateAllowedTools` and the allowed-tools route, with re-sync, settings sync and attention resolve. The re-sync rule in the attachment capability files. `toolServers` in the employee capabilities response. `mcp-allowed-tools-editor.tsx` on the server Overview tab. The "Tool servers" group in the Capabilities window. Labels in the Access summary. About 520 production lines and 330 test lines. | 3, 4 | `apps/core/src/application/mcp/mcp-server-tool-discovery.ts`, `apps/core/src/application/mcp/mcp-server-service.ts`, `apps/core/src/application/mcp/mcp-attachment-capability.ts`, `apps/core/src/adapters/storage/postgres/repositories/mcp-attachment-capability.postgres.ts`, `apps/core/src/control/server/routes/browser-mcp-servers.ts`, `apps/core/src/control/server/routes/browser-agents.ts`, `apps/web/src/features/operations/operations-queries.ts`, `apps/web/src/features/operations/routes/mcp-server-overview.tsx`, `apps/web/src/features/operations/routes/mcp-allowed-tools-editor.tsx`, `apps/web/src/features/operations/routes/mcp-server-detail.tsx`, `apps/web/src/features/agents/agents-queries.ts`, `apps/web/src/features/agents/components/agent-setup-manager.tsx`, `apps/web/src/features/agents/detail/tabs/agent-access-tab.tsx` | Re-sync cases (empty to set, set to wider, set to empty, switched-off binding stays off) in `apps/core/test/integration/mcp-attachment-capability.postgres.integration.test.ts`; `toolServers` shape in `apps/core/test/unit/control/server/browser-agents.test.ts`; end-to-end "the owner picks allowed tools from the server's tool list and an attached employee can call them without reattaching" (item 3) and "an attached server's tools show in the employee's Capabilities window and can be switched off and on for that employee" (item 4) in the new `apps/core/test/e2e/console-mcp-allowed-tools.postgres.e2e.test.ts` | T1 | yes | |
| T4 | Delete a tool server clearly, with plain errors | `McpServerRepository.deleteServer` (port and Postgres adapter). `McpServerService.deleteServer` with revoke first, audit, settings sync and attention resolve. The DELETE route. `browser-mcp-error-messages.ts` replacing the catch-all. The Delete button and confirmation naming employees. Plain error display in the server, connect and attach dialogs. About 300 production lines and 260 test lines. | 5, 6 | `apps/core/src/domain/ports/repositories.ts`, `apps/core/src/adapters/storage/postgres/repositories/mcp-server-repository.postgres.ts`, `apps/core/src/application/mcp/mcp-server-service.ts`, `apps/core/src/control/server/routes/browser-mcp-servers.ts`, `apps/core/src/control/server/routes/browser-mcp-error-messages.ts`, `apps/web/src/features/operations/routes/mcp-server-overview.tsx`, `apps/web/src/features/operations/routes/mcp-server-detail.tsx`, `apps/web/src/features/operations/routes/mcp-connect-server-dialog.tsx`, `apps/web/src/features/operations/routes/mcp-agent-attachments-dialog.tsx` | "deleting a server takes its tools away from every attached employee and frees the name" in `apps/core/test/integration/mcp-server.postgres.integration.test.ts`; new `apps/core/test/unit/control/browser-mcp-error-messages.test.ts`; end-to-end "deletes a tool server after a confirmation that names the employees who lose it" (item 5) and "shows plain words and a next step when connecting, testing, attaching or deleting a tool server fails" (item 6) in the new `apps/core/test/e2e/console-mcp-delete.postgres.e2e.test.ts` | T3 | yes | |

New moving parts: owner attention items table, port, adapter and service (1, 2); Console tool discovery for a server (3). No new package or service.

## Notes

- **Order.** T1 first. T2 and T3 both wait for T1 and can run side by side.
  - T2 owns the attention routes, the navigation summary and the new `attention-queries.ts`. It does not edit `operations-queries.ts`, which T3 owns.
  - T4 waits for T3. Both change `browser-mcp-servers.ts`, `mcp-server-service.ts`, `mcp-server-overview.tsx` and `mcp-server-detail.tsx`.
  - T4 also changes `domain/ports/repositories.ts` after T1, through T3.
  - T1 alone owns the migration folder and the schema index.
- **Proof.**
  - End-to-end tests run nightly. The named cases in `apps/core/test/e2e/` are the proof for review.
  - Postgres integration tests (`owner-attention`, `mcp-attachment-capability`, `mcp-server`) run in pull request CI and prove the storage contracts.
  - No live Slack or Telegram checks.
- Ruling: the attention store is its own table, not more rows in `pending_access_requests` - refusals happen before any request row exists, the pending rows expire after 24 hours, and attention items need dedupe, count and dismiss.
- Ruling: only the listed recording points record - "internal errors" means the three named catches, so the table does not become a second log. More points can be added later with the same service.
- Ruling: refusals are detected with a typed `McpCapabilityRefusal` raised in `buildReviewedMcpCapabilityCandidate` before the shared `normalizeMcpToolScope` - the server id is needed for the dedupe key and the auto-resolve, and the shared scope function has other callers.
- Ruling: summaries come from host templates, and the agent's reason is stored redacted and capped in the detail - the agent's text is untrusted. Fix links are built by the server from the item's kind and ids, never from agent text.
- Ruling: the host's own chat messages from the capability review become the one neutral line, the same wording as the in-progress fix - Done-when 2 depends on these lines, and that fix does not cover `ipc-admin-handlers.ts`. No ATTN-1 part touches that fix's 10 files.
- Ruling: Console discovery uses the runtime's own client path with the public-address check and the egress denylist, and borrows the first attached employee's credentials when the server needs a login - credentials are stored per employee. `stdio_template` cannot run in the control process. In both cases the owner types the names. The call goes only to the server's own endpoint, which the runtime already calls.
- Ruling: saving allowed tools re-syncs every attached employee but never turns on again a binding the owner switched off - otherwise the per-employee switch in Done-when 4 would be undone by the next save.
- Ruling: Done-when 4 lists attached servers as one capability per server, with its tools shown under it - the attachment capability is one catalog item per server today. Per-employee lists of single tools would need a new capability shape and are not in this story.
- Ruling: deleting a server revokes first, then deletes, then syncs settings - the binding cascade alone would leave the capability bindings active, because the sync joins through bindings. Approvals reviewed for the old server are not inherited by a new one with the same name, because the definition fingerprint differs. T4's integration test pins this.
- Ruling: the connect dialog keeps its Advanced allowed tools field - it still helps when adding a server whose tools you know. The server page is now the place to change them.
- Ruling: Waiting on you keeps one page with two panels (attention items above questions) - the sidebar item and route stay the same, and the owner asked for one place in the Console.
- Ruling: tests seed items through `OwnerAttentionService.record` in T2 and T3 - T1's end-to-end test proves the real recording entry points, and the review rules ask for one owner test per behaviour.

| Part | Production files | Estimated changed lines | New test lines included |
|---|---|---|---|
| T1 | 16 | 450 | 380 |
| T2 | 10 | 330 | 200 |
| T3 | 13 | 520 | 330 |
| T4 | 9 | 300 | 260 |
