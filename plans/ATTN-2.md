# Owners see and fix what their AI employees get stuck on, and can manage tool servers fully

2 parts · Risks: a new tool server allows every tool it lists unless the owner unticks it · New moving parts: none

## What changes for you

- In the connect dialog and the Replace configuration dialog, Gantry lists the server's tools after the address is entered, as a checklist with every tool checked, in place of the free-text allowed tools field.
- When Gantry cannot list the tools (local process, needs a login, cannot be reached, or the list is cut short), the dialog says why and keeps the typed tool names field.
- A server connected from the Console starts with exactly the checked tools allowed, so attached employees get them straight away.
- In employee Access, Capabilities, each attached tool server sits under its own header with the server name, its allowed tools listed below and one switch for the whole server.
- The dialog and the tool server page use the same checklist.
- Servers that an AI employee asks for, and servers added through the API, still start with no tools allowed.

Design: none (these changes reuse the connect dialog, the tool server page and the employee Capabilities window, and follow the Tools and Roster design language)

## Why

Owners do not know which tools a server offers, so they cannot pick them when connecting, and a server connected with no tools leaves employees with nothing until the owner finds the server page.

## Done when

1. **When the owner connects or replaces a tool server, the dialog lists the server's tools once the address is entered, all checked, and the server is connected with exactly the checked tools allowed, so an employee attached afterwards can use them without further steps.**
2. **When the tools cannot be listed before connecting, the dialog says why in plain words and takes typed tool names, and connecting still works.**
3. **An attached tool server shows in the employee Access, Capabilities window under a header with the server name, with its allowed tools listed below and one switch that grants or removes the whole server for that employee only.**

## Risks

Risks: a tool server connected from the Console now allows every tool it lists unless the owner unticks it. Gantry does not ask before each call to an allowed tool, so an attached employee can use all of them at once. No employee gets the tools until the owner attaches it, and the owner can untick tools in the dialog, on the server page, or for one employee. Existing servers do not change, and nothing is deleted.

## For the builders

### Done-when details

**What is there today (found while planning).**

- **This story builds on ATTN-1.** ATTN-1 is approved. Its T4 and T5 have no code yet, so this plan names their pieces by name and shape, not by line.
  - ATTN-1 T4 adds `apps/core/src/application/mcp/mcp-server-tool-discovery.ts` and `GET /ui/api/mcp-servers/:id/tools`. The route returns `{ status: 'listed' | 'needs_login' | 'local_process' | 'unreachable', tools: [{ name, description? }], truncated }` for a saved server. It borrows the first attached employee's credentials and caches the result for 60 seconds per server.
  - ATTN-1 T4 also adds `apps/web/src/features/operations/routes/mcp-allowed-tools-editor.tsx` on the server page, and a "Tool servers" group in the Capabilities window (`agent-setup-manager.tsx`). In that group each server is a row with its tool names and a checkbox. The data comes from `toolServers: [{ serverId, name, capability: { id, version } | null, tools }]` in `GET /ui/api/agents/:id/capabilities`.
  - ATTN-1 T5 adds `apps/core/src/control/server/routes/browser-mcp-error-messages.ts`, which turns tool server errors into plain sentences. T5 also changes `mcp-connect-server-dialog.tsx` to show `error.message` and drop local fallback wording.
  - The ATTN-1 Ruling "the connect dialog keeps its Advanced allowed tools field" is replaced by this story (see Notes).
- **The connect dialog** (`apps/web/src/features/operations/routes/mcp-connect-server-dialog.tsx`, 423 lines) serves both Connect and Replace configuration through its `replacement` prop.
  - Replace creates a new server named `<name>-replacement` through the same `POST /ui/api/mcp-servers`. It does not update the old one (`:113-118`, `:174-179`).
  - Allowed tools come from the Advanced textarea `tools` (`:278-292`), split by `splitLines` (`:90`). Replace pre-fills it with the old server's patterns (`:286`).
  - The form is uncontrolled and read through `FormData` on submit (`:69-99`).
  - For Replace, a URL with private parameters is not sent to the browser. The URL field stays empty and the hint says to re-enter it (`:233-243`, from `browserEndpoint` and `endpointHasParameters` in `browser-mcp-servers.ts:450-453`).
- **Checks that already exist before saving.** `McpServerService.connectServer` (`apps/core/src/application/mcp/mcp-server-service.ts:64-103`) calls:
  - `validateTransportConfig` (`mcp-server-policy.ts:101`). It allows `http` only for a loopback IP (`:119-126`).
  - `assertNoRawSecretsInMcpConfig` (`domain/mcp/mcp-servers.ts:194`).
  - `validateToolPatternPolicy` with `MCP_TOOL_PATTERN = /^[A-Za-z0-9_.-]+(?:\*)?$/` (`mcp-server-service.ts:660-690`). A trailing `*` makes a wildcard.
  - `assertRemoteMcpDestinationPublic` (`mcp-server-policy.ts:158`).
- **The runtime client path.**
  - `connectMcpToolProxyClient` (`mcp-tool-proxy-connection.ts:79-105`) first checks the egress denylist (`assertMcpNetworkHostAllowed`, `mcp-tool-proxy-network.ts:7-28`, which throws `FORBIDDEN`). It then re-checks the public address, builds the guarded fetch (`createGuardedMcpFetch`, with `redirect: 'error'`) and connects with the fixed `MCP_PROXY_TIMEOUT_MS = 60_000` (`:23`).
  - It stores every client in the shared cache itself (`:92-104`). The cache key holds app, employee, conversation, thread, server id, binding id, source revision and config (`mcp-tool-proxy-client-cache.ts:83-94`). `closeCachedMcpClient(capability)` (`:67`) removes and closes it.
  - `stdio_template` cannot run in the control process (`mcp-tool-proxy-connection.ts:146-149`).
  - `fetchMcpToolListPages` (`mcp-tool-list-fetch.ts:34`) caps the list at 20 pages, 200 tools per page and `MAX_MCP_REMOTE_TOOLS_TOTAL = 1_000` (`:1-3`), and returns `truncated`.
  - Control routes can read the egress denylist through `ctx.getEgressSettings?.()` (`control/server/handler-context.ts:141`). The control server fills it (`control/server/index.ts:446`), and the API route already passes it the same way (`control/server/routes/mcp-servers.ts:241`).
- **Route guards.** Every non-GET route in `apps/core/src/control/server/routes/browser-mcp-servers.ts` passes through the same guards (`:187-214`):
  - `requireBrowserMutationSession` (CSRF and origin);
  - the `mcp:admin` role;
  - recent re-sign-in in hosted mode.

  Connect is at `:216-243`. The catch-all is at `:394`, and T5 replaces it with its mapper.
- **Request contracts** live in `packages/contracts/src/mcp-servers/index.ts`. `ConnectMcpServerRequestSchema` is at `:75-90`, and `McpServerTransportConfigSchema` is at `:22-29`.
- **Other ways a server is added.** Agent requests (`request_mcp_server`, `jobs/ipc-admin-handlers.ts:745`) and the API (`routes/mcp-servers.ts`) call `connectServer` with their own patterns. The default-all rule therefore stays in the dialog and does not touch `connectServer`.
- **Per-call approval does not apply to allowed MCP tools.** This is the basis of the risk line.
  - The employee's server capability projects to `mcp__<server>__<tool>` rules (`shared/semantic-capabilities.ts:408-418`). These land in `toolPolicyRules` (`runtime/group-run-context.ts:108-120`).
  - The inline lane passes them as `allowedToolRules` to `evaluateToolPolicy` (`app/bootstrap/inline-agent-loop-tools.ts:351-366`). A match returns `allow` ("Allowed by selected capability", `shared/tool-execution-policy-service.ts:240-257`). `coordinatePermissionDecision` then returns a machine `allow_once` with no approval card (`runtime/permission-decision-coordinator.ts:253-264`).
  - The worker lane uses the same allowed-rule check (`runner/tool-gate-core.ts:235-257`).
  - The server's risk class does not change this. No code in `shared/tool-execution-policy-service.ts`, `runtime/permission-decision-coordinator.ts` or `runner/tool-gate-core.ts` reads the capability's `risk`.
  - Only these still stop or ask before that point:
    - a route refusal;
    - the locked access preset (`:202`);
    - a fixed authority image;
    - a hard-deny rail;
    - missing tool input (`domain/permission-deterministic-rails.ts:182`).
- **The test fixture.** `startMcpTestServer` (`apps/core/test/agent-e2e/fixtures/mcp-test-server.ts:1,29`) is an in-process Streamable HTTP server with exactly `echo` and `get-sum`.
- **The existing connect test.** `apps/core/test/e2e/console-mcp-connect.postgres.e2e.test.ts:235-240` types `https://1.1.1.1/mcp` and fills "Allowed tool names (optional)" under Advanced. Line `:276` expects `read_*` in the attach picker. If the dialog lists tools as soon as an address is entered, this test would make a real outbound call and lose its field. T1 updates it.
- **The existing browse test.** `apps/core/test/e2e/console-mcp-browse.postgres.e2e.test.ts` connects its servers through the API at `https://1.1.1.1/mcp` (`:91-103`). It then opens Replace configuration on `cedar` and clicks Connect server at once (`:188-198`). With a pre-filled URL, Replace would start listing from `1.1.1.1` when it opens. T1 updates it.

1. **The dialog lists the server's tools, all checked, and connects with the checked ones (T1).**
   - **One listing core.** `mcp-server-tool-discovery.ts` gets one exported function that takes a transport config. Both the saved-server route (T4) and the new preview route use it:
     `listMcpToolsForConfig({ appId, config: McpServerTransportConfig, credentialRefs, resolvedCredentials?, egressDenylist, lookupHostname, timeoutMs })` returns the same result shape as T4's route.
     - For `stdio_template`, it returns `local_process` before anything else. Nothing runs.
     - It runs `validateTransportConfig`, `assertNoRawSecretsInMcpConfig` and `assertRemoteMcpDestinationPublic`. These throw `ApplicationError` as today.
     - When `credentialRefs` is not empty and `resolvedCredentials` is absent, it returns `needs_login` without contacting the server.
     - It builds a made-up `MaterializedMcpCapability`:
       - `serverId` and `bindingId` are both `mcp-preview:<randomUUID>`;
       - `agentId` is `console-preview`;
       - the config's headers are merged with `resolvedCredentials` when given;
       - the pattern lists are empty.
     - It calls `connectMcpToolProxyClient` with `egressDenylist`. The denylist check throws `FORBIDDEN`. It then calls `fetchMcpToolListPages` with `timeoutMs`.
     - It always calls `closeCachedMcpClient(<the same made-up capability>)` in a `finally`, after success and after failure. The random key means the preview never reuses or leaves behind a cached client.
     - A 401 or 403 from the server gives `needs_login`. This covers the SDK's unauthorized error and an HTTP error with code 401 or 403.
     - Any other connect, transport or timeout failure gives `unreachable`. It is logged with the error detail, and the detail never goes to the page.
     - T4's saved-server path resolves the borrowed employee's credentials and calls this function. It keeps its 60-second cache and its own result.
   - **A timeout for listing.** `connectMcpToolProxyClient` gets an optional `timeoutMs` option. The default stays `MCP_PROXY_TIMEOUT_MS`. Listing uses 10 seconds for connect and list together, so the dialog never waits a minute.
   - **The preview route.** `POST /ui/api/mcp-servers/discover-tools` sits after the shared mutation guards in `browser-mcp-servers.ts`, so CSRF, origin, `mcp:admin` and hosted re-sign-in apply.
     - It uses POST because the URL can carry private parameters, which must not go in a GET address or a cache.
     - The body is a new `DiscoverMcpServerToolsRequestSchema` in `packages/contracts/src/mcp-servers/index.ts`: `{ transport, config, credentialRefs (default []) }`.
     - It calls `listMcpToolsForConfig` with the session's app, `ctx.getEgressSettings?.().denylist ?? []`, `defaultHostnameLookup` and no `resolvedCredentials`.
     - It responds 200 with the result and `cache-control: no-store`.
     - Thrown errors go through T5's `browser-mcp-error-messages.ts`. T1 adds one mapping there for the egress denylist error: "This server address is blocked by your network rules. Choose another address."
     - It stores nothing and writes no audit row. The connect that follows is audited as today.
     - The route must be matched before any `/ui/api/mcp-servers/:id` pattern. No existing POST pattern matches a single segment.
   - **Shared checklist (web).** A new reusable `apps/web/src/features/operations/routes/mcp-tool-checklist.tsx` is used by the connect dialog (both modes) and by T4's `mcp-allowed-tools-editor.tsx`, following the reusable-components rule in `apps/web/AGENTS.md`. It shows:
     - a search box, when there are more than 10 tools;
     - "Check all" and "Clear";
     - one checkbox per tool, whose accessible name is the tool name, with the description under it as plain text only (descriptions come from a third party) and clamped to two lines;
     - names that cannot be allowed shown disabled, with the note "Gantry cannot allow this name because it has characters tool names cannot use.";
     - a note when the list was cut short;
     - the "Type tool names" field, when the parent asks for it.

     The parent owns the state, so T4's editor can pre-check the current allowed tools while the dialog pre-checks all of them.
   - **A pure selection rule (web).** A new `apps/web/src/features/operations/mcp-tool-selection.ts` exports:
     - `isSelectableToolName(name)`, true only for `/^[A-Za-z0-9_.-]+$/`. A listed name that contains `*` would turn into a wildcard, so it is never selectable.
     - `allowedToolPatternsFor({ checked, typed })`. It returns the checked exact names plus the typed names, trimmed and with duplicates removed.

     The dialog never turns a list into a `*` pattern, including a list that was cut short.
   - **Dialog behaviour.**
     - The Advanced "Allowed tool names (optional)" textarea goes. A "Tools" section sits under the address (or package) field, outside Advanced.
     - The URL field and the protocol become controlled state.
     - 500 ms after the URL stops changing and parses as an `http:` or `https:` URL, the dialog calls the preview route. Each new call aborts the one before. A changed URL or protocol drops the old list at once.
     - Adding or removing a credential mapping lists again, so a mapping added after the address gives `needs_login`.
     - `listed` checks every selectable tool.
     - While listing, the section shows a `Spinner` with "Listing tools…", and the Connect button is disabled, so nobody connects with an empty selection by accident.
     - On submit, `allowedToolPatterns` is `allowedToolPatternsFor(...)`.
     - After connect, the existing attach step and its receipt ("Attaching grants access to …") stay as they are.
   - **Replace.** When the old endpoint has no private parameters, the URL is pre-filled and listing starts when the dialog opens. When it has private parameters, listing waits until the URL is typed again. Every listed tool starts checked, as Done-when 1 says. In the fallback cases below, the typed field is pre-filled with the old server's allowed tools, as today.
   - **Proof (T1).**
     - Unit cases for `listMcpToolsForConfig` in `apps/core/test/unit/application/mcp-server-tool-discovery.test.ts`. T4 creates this file; if it does not exist, T1 creates it. The cases use fake client adapters through the `adapters` parameter of `connectMcpToolProxyClient` and a fake `lookupHostname`:
       - a private address is refused (`lookupHostname` returns `10.0.0.5`);
       - an egress denylist match is refused;
       - an `http://127.0.0.1` URL is allowed and lists tools;
       - `stdio_template` gives `local_process` and creates no client;
       - a credential mapping gives `needs_login` and creates no client;
       - a 401 gives `needs_login`;
       - a timeout gives `unreachable`;
       - after success and after failure the client is closed and the cache is empty for that key;
       - a list cut short keeps `truncated: true`.
     - Unit cases in the new `apps/web/src/features/operations/mcp-tool-selection.test.ts`:
       - names with `*`, spaces or slashes are not selectable;
       - the result is exact names only, with no duplicates, and typed names are added;
       - nothing becomes a wildcard.
     - A case in `apps/core/test/unit/control/browser-mcp-error-messages.test.ts` (T5's file) for the egress denylist sentence.
     - End-to-end test "lists a new server's tools all checked and connects with exactly the checked tools, so an employee attached next can call them", in the new `apps/core/test/e2e/console-mcp-connect-tools.postgres.e2e.test.ts`. It uses the signed-in Console Playwright harness, as `console-mcp-connect.postgres.e2e.test.ts` does. The only edge fake is `startMcpTestServer`, connected at its `http://127.0.0.1` URL with default settings and no bypass.
       - Open Connect from Tools and enter a name and the fixture URL. `get-sum` and `echo` are listed and checked.
       - Uncheck `echo`, connect, and attach an employee in the attach step.
       - After reload, the server page shows only `get-sum` allowed.
       - `McpToolProxy.callTool` for that employee returns 42 for `get-sum`, as in `mcp-client-loop.postgres.e2e.test.ts`, and `echo` is refused.
       - Open Replace configuration on that server. Both tools are listed and checked.
       - Change the URL to an address with nothing listening. The old list disappears and the "could not reach" note shows.
       - Put the fixture URL back. Both tools are listed again.
       - Connect. After reload, `<name>-replacement` shows both tools allowed.
     - Update `apps/core/test/e2e/console-mcp-connect.postgres.e2e.test.ts` so it makes no outbound call. Point it at a `startMcpTestServer` URL. In place of typing `read_*` under Advanced, the non-skip scenarios uncheck `echo` and expect `get-sum` in the attach picker (`:276`). The skip scenario keeps every listed tool.
     - Update `apps/core/test/e2e/console-mcp-browse.postgres.e2e.test.ts` so the server it replaces (`cedar`) is connected at a `startMcpTestServer` URL. The Replace step waits for the listed tools before it clicks Connect server. Servers that never open the dialog can keep their address.
     - T4's end-to-end case "the owner picks allowed tools from the server's tool list…" in `console-mcp-allowed-tools.postgres.e2e.test.ts` keeps passing with the shared checklist. Checkbox names stay the tool names.

2. **When tools cannot be listed, the dialog says why and takes typed names (T1).**
   - **Plain reasons.** Each reason shows above the "Type tool names" field:
     - `local_process`: "Gantry cannot list a local-process server's tools before it runs. Type the tool names."
     - `needs_login`: "This server needs a login, so Gantry cannot list its tools before it is connected. Type the tool names, or connect now and choose them on the server page after you attach an employee."
     - `unreachable`: "Gantry could not reach this server to list its tools. Check the address, or type the tool names." A "Try again" button lists again.
     - `listed` with no tools: "This server lists no tools. Type tool names if you know them."
     - `listed` and `truncated`: "This server lists more tools than Gantry can show. Type any others you need." The checklist stays, and typed names are added to the checked ones.
     - A refused address (the route returned an error): T5's mapped sentence, for example the private-network or denylist sentence. Connecting gives the same sentence, because `connectServer` runs the same checks.
   - Connect is enabled in every fallback state. The typed field is optional, so connecting with no tools still works and the receipt says tool access stays off, as today.
   - **Proof (T1).** End-to-end test "explains why tools cannot be listed and connects with typed tool names", in `console-mcp-connect-tools.postgres.e2e.test.ts`:
     - **Local process.** Choose Local process. The local-process note shows. Type `get-sum` and connect. After reload, the server page shows `get-sum` allowed.
     - **Login needed.** Enter the fixture URL, then add a credential mapping under Advanced. The login note shows. Type `get-sum` and connect. After reload, `get-sum` is allowed.
     - **Unreachable.** Enter `http://127.0.0.1:<port with nothing listening>/mcp`. The "could not reach" note shows. Type `echo` and connect. The server is created with `echo` allowed.
     - No step contacts a host outside the test.

3. **Capabilities shows each tool server under a header with one switch (T2).**
   - In the "Tool servers" group that T4 adds to `agent-setup-manager.tsx`, each attached server becomes a header with the server's display name. On the header's right there is one `Switch` (`apps/web/src/ui/primitives/switch.tsx`, already used in `preferences-route.tsx`) with the accessible name "Allow <server name> for <employee name>". The allowed tool names are listed under the header as text.
   - The switch adds or removes that server's `capability.id:capability.version` in the window's existing selection. It replaces T4's checkbox. The window's existing Save stores it through `PUT /ui/api/agents/:id/capabilities`, as every capability is saved today (`agent-setup-manager.tsx:80-100`).
   - A server with `capability: null` keeps T4's "No tools allowed yet" text and link to its server page, under the header, with no switch.
   - A server's capability shows only under its header, never again in the general capability list.
   - Move the group into its own component, `apps/web/src/features/agents/components/agent-tool-server-group.tsx`, so `agent-setup-manager.tsx` stays under the 300-line guide in `apps/web/AGENTS.md`. If T4 already put the group in its own file, T2 changes that file in place of making a new one, and the coordinator corrects the Scope.
   - No API change. T4's `toolServers` already carries the name, the capability and the tools.
   - **Proof (T2).** Update T4's end-to-end case "an attached server's tools show in the employee's Capabilities window and can be switched off and on for that employee" in `apps/core/test/e2e/console-mcp-allowed-tools.postgres.e2e.test.ts`. Do not add a second test.
     - It checks a heading with the server's name and the allowed tool names under it.
     - It uses `getByRole('switch', { name: 'Allow <server> for <employee>' })` in place of the checkbox.
     - The rest stays: off after reload, a second employee on the same server still has it, still off after the allowed tools change, and on again after reload.

## Tasks

**T1 is done when**

- The connect and Replace dialogs list a server's tools once the address is entered, all checked, and connect with exactly the checked names. An attached employee can then call them.
- When the tools cannot be listed, the dialog says why in plain words and connects with typed names. Listing never leaves a cached client behind and never sends a wildcard.

**T2 is done when**

- Each attached tool server in Capabilities shows under a header with its name and allowed tools, with one switch that grants or removes it for that employee only.

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | List a server's tools when connecting | `listMcpToolsForConfig` in T4's discovery module, which T4's saved-server path also uses. The optional `timeoutMs` on `connectMcpToolProxyClient`. `DiscoverMcpServerToolsRequestSchema` and `POST /ui/api/mcp-servers/discover-tools`. The egress denylist sentence in T5's mapper. The shared `mcp-tool-checklist.tsx` and the pure `mcp-tool-selection.ts`. The Tools section in the connect and Replace dialog in place of the Advanced field, listing on address entry, all checked, and plain fallback reasons with typed names. T4's editor switched to the shared checklist. About 450 production lines and 420 test lines. | 1, 2 | `apps/core/src/application/mcp/mcp-server-tool-discovery.ts`, `apps/core/src/application/mcp/mcp-tool-proxy-connection.ts`, `apps/core/src/control/server/routes/browser-mcp-servers.ts`, `apps/core/src/control/server/routes/browser-mcp-error-messages.ts`, `packages/contracts/src/mcp-servers/index.ts`, `apps/web/src/features/operations/operations-queries.ts`, `apps/web/src/features/operations/mcp-tool-selection.ts`, `apps/web/src/features/operations/routes/mcp-tool-checklist.tsx`, `apps/web/src/features/operations/routes/mcp-connect-server-dialog.tsx`, `apps/web/src/features/operations/routes/mcp-allowed-tools-editor.tsx`, `apps/web/src/features/operations/mcp-tool-selection.test.ts`, `apps/core/test/unit/application/mcp-server-tool-discovery.test.ts`, `apps/core/test/unit/control/browser-mcp-error-messages.test.ts`, `apps/core/test/e2e/console-mcp-connect-tools.postgres.e2e.test.ts`, `apps/core/test/e2e/console-mcp-connect.postgres.e2e.test.ts`, `apps/core/test/e2e/console-mcp-browse.postgres.e2e.test.ts` | Listing cases (private address refused, egress denylist refused, loopback http listed, local process, credential mapping and 401 give needs_login, timeout gives unreachable, client closed and cache empty after success and failure, cut-short list) in `apps/core/test/unit/application/mcp-server-tool-discovery.test.ts`; selection cases in the new `apps/web/src/features/operations/mcp-tool-selection.test.ts`; the denylist sentence in `apps/core/test/unit/control/browser-mcp-error-messages.test.ts`; the fixture URL and checklist steps in `apps/core/test/e2e/console-mcp-connect.postgres.e2e.test.ts`; the fixture URL for the replaced server in `apps/core/test/e2e/console-mcp-browse.postgres.e2e.test.ts`; end-to-end "lists a new server's tools all checked and connects with exactly the checked tools, so an employee attached next can call them" (item 1) and "explains why tools cannot be listed and connects with typed tool names" (item 2) in the new `apps/core/test/e2e/console-mcp-connect-tools.postgres.e2e.test.ts` | ATTN-1/T4, ATTN-1/T5 | yes | |
| T2 | Tool servers under their own header in Capabilities | Each attached server in the Capabilities window as a header with its name, its allowed tools below and one per-employee switch in place of T4's checkbox, in a new `agent-tool-server-group.tsx`. The server's capability is not shown again in the general list. About 90 production lines and 40 changed test lines. | 3 | `apps/web/src/features/agents/components/agent-setup-manager.tsx`, `apps/web/src/features/agents/components/agent-tool-server-group.tsx`, `apps/core/test/e2e/console-mcp-allowed-tools.postgres.e2e.test.ts` | End-to-end "an attached server's tools show in the employee's Capabilities window and can be switched off and on for that employee" (item 3), updated in `apps/core/test/e2e/console-mcp-allowed-tools.postgres.e2e.test.ts` to check the header, the tool names and the switch | ATTN-1/T4 | yes | |

New moving parts: none

## Notes

- **Order.** T1 starts after ATTN-1/T5 merges, and ATTN-1/T5 itself waits for ATTN-1/T4. T2 starts after ATTN-1/T4 merges. T1 and T2 share no files and can run side by side.
  - T1 waits for T5, not only T4. T5 changes `mcp-connect-server-dialog.tsx`, `browser-mcp-servers.ts` (its catch-all becomes the mapper) and adds `browser-mcp-error-messages.ts`, which T1 extends. Building T1 first would conflict in the dialog and would leave the listing errors without plain wording.
  - T1 changes T4's `mcp-server-tool-discovery.ts`, `mcp-allowed-tools-editor.tsx` and `operations-queries.ts`, and T4's test file `mcp-server-tool-discovery.test.ts`. It changes T5's `browser-mcp-error-messages.ts` and its test.
  - T2 changes T4's `agent-setup-manager.tsx` and T4's end-to-end file `console-mcp-allowed-tools.postgres.e2e.test.ts`.
  - If ATTN-1/T4 has not started when this plan is approved, the coordinator may instead tell T4 to give its discovery module the transport-config signature from the start. T1 then only adds the preview route and the web parts.
- **Proof.**
  - End-to-end tests run nightly. The named cases in `apps/core/test/e2e/` are the proof for review.
  - This story changes no storage, so it adds no Postgres integration test.
  - No live Slack or Telegram checks.
- Ruling: the owner's request became its own story - ATTN-1 is already approved and building.
- Ruling: the connect and Replace dialog replaces the Advanced allowed tools field with the listed checklist and a typed field for fallback cases - this replaces ATTN-1's Ruling that the connect dialog keeps that field, because the owner asked that tools be listed and checked by default when connecting.
- Ruling: all listed tools start checked, and this rule lives in the dialog, not in `connectServer` - the owner asked to "add everything by default and then let user uncheck". Agent requests (`request_mcp_server`) and the API keep their own patterns, so nothing widens there without the owner seeing the list.
- Ruling: Replace also starts with every listed tool checked, not with the old server's allowed tools - Done-when 1 says "all checked" for connect and replace alike. The old allowed tools still pre-fill the typed field when the tools cannot be listed.
- Ruling: listing uses one function that takes a transport config, shared by the saved-server route and the preview route - one copy of the address, denylist, size and close rules. The saved-server path keeps its borrowed credentials and its cache.
- Ruling: the preview borrows no credentials. Any credential mapping, or a 401 or 403, gives `needs_login` - credentials are resolved per employee, and there is no employee before connecting. The owner types names, or picks tools on the server page after attaching an employee (T4).
- Ruling: the preview route is POST, behind the same administrator, CSRF and re-sign-in guards as the other server mutations, with `cache-control: no-store` and no audit row - the URL can hold private parameters, and nothing is stored. The connect that follows is audited as today.
- Ruling: the preview uses a made-up cache key and always closes the client in a `finally` with `closeCachedMcpClient` - `connectMcpToolProxyClient` stores every client in the shared cache itself, so not closing it would keep a connection open for each address the owner types.
- Ruling: listing has its own 10-second limit through a new optional `timeoutMs` - the runtime limit is 60 seconds, which is too long for a dialog.
- Ruling: only exact names are sent, names with `*` or other characters tool names cannot use are shown disabled, and a list that was cut short never becomes a wildcard - `MCP_TOOL_PATTERN` treats a trailing `*` as a wildcard, so a listed name like `foo*` would allow more than the owner saw.
- Ruling: the preview can reach a loopback address over http, like connect and the runtime already can (`mcp-server-policy.ts:119-126`) - only administrators who have recently signed in again can call it, and it returns only tool names or a status. Adding a new guard here needs the owner's agreement first, under the repo rules.
- Ruling: the Capabilities window keeps one switch per server, with the tool names for display only - the owner chose per-server granting. The server's capability is one catalog item, so per-tool grants would need a new capability shape.
- Ruling: Done-when 3 is proven by updating T4's existing end-to-end case, not by adding a second one - the review rules ask for one owner test per behaviour, and the switch replaces T4's checkbox in the same window.
- Ruling: the existing connect test and the Replace step of the browse test move to the in-process fixture - listing on address entry, or on opening Replace with a pre-filled address, would otherwise make a real outbound call to `1.1.1.1` in the nightly run. Any end-to-end test that drives the connect or Replace dialog, including ATTN-1 T5's new tests if T1 lands after them, must use the fixture URL or a loopback port with nothing listening.
- Ruling: the story keeps the title Forge recorded for it in `.factory/stories/ATTN-2/story.json`, even though it matches ATTN-1's title - the coordinator asked to keep it. Renaming is the owner's call.

| Part | Production files | Estimated changed lines | New test lines included |
|---|---|---|---|
| T1 | 10 | 450 | 420 |
| T2 | 2 | 90 | 40 |
