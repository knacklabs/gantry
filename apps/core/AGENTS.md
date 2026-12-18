# Apps Core

## Scope

- `apps/core/src/` contains the runtime, routing, session, memory, and storage code for Gantry.

## Ambient liveness: user-visible behaviors and their flow tests

- Truthful typing: `apps/core/test/unit/runtime/group-liveness-state.test.ts` — `orders a slow typing start before terminal off and ends typing off`; `apps/core/test/unit/runtime/live-ux-dispatcher.test.ts` — `republishes explicit typing refreshes and always delivers terminal off`; `apps/core/test/unit/channels/slack.test.ts` — `shows the thinking status in the reply thread and clears it at the end`, `skips the thinking status quietly for 10 minutes after Slack refuses it`; `apps/core/test/unit/runtime/live-ux-dispatcher.test.ts` — `keeps concurrent Slack thread typing in separate lanes`; `apps/core/test/e2e/slack-live-receipt.postgres.e2e.test.ts` — `shows is thinking in the reply thread while the employee works and clears it at the end`, `keeps eyes and the reply when Slack refuses the thinking status, and asks Slack only once`; `apps/core/test/unit/channels/telegram.test.ts` — `sends typing into the originating Telegram topic`; `apps/core/test/unit/channels/app.test.ts` — `declares outbound-only App typing absent without logging typing errors`, `declares generation-bearing App typing explicit and publishes end to end`, `keeps a healthy long App turn typing through consumer staleness expiry`, `reports typing as off after the bounded staleness window`, `ends an in-flight typing start on shutdown without repopulating live state`, `fences heartbeat starts before the shutdown snapshot so consumers end not-typing`, `publishes terminal typing off for every active thread before disconnecting`, `continues producer shutdown when one terminal typing emit fails`, `detaches a terminal typing emit that never settles so a successor producer can start`, and `seeds a cursor-restored tracker before rejecting an older producer generation`; `apps/core/test/unit/channels/provider-account-channel-connect.test.ts` — `disconnects the App producer when its durable lease is lost`.
- Single 180-second stall notice and recovery: `apps/core/test/unit/runtime/group-liveness-state.test.ts` — `turns explicit typing off through a stalled failed delivery, then refreshes immediately after success`, `keeps a rejected stall claim sticky until a successful visible delivery`, and `retries a definitive missing stall notice only after the retry delay`.
- Seen reaction stays through the reply, with no swap: `apps/core/test/unit/bootstrap/live-reaction-lifecycle.test.ts` — `keeps the seen reaction through a long turn`; the early reaction for a message the employee will answer is `apps/core/test/unit/runtime/arrival-receipt.test.ts` and, end to end, `apps/core/test/e2e/slack-live-receipt.postgres.e2e.test.ts`; selected-target thread inheritance is pinned in `apps/core/test/unit/runtime/group-processing.test.ts` by `inherits the route thread for the newest unannotated reaction target`, `clears the route thread when the reaction scan selects an earlier plain-channel message`, and `carries the back-scanned reaction target thread instead of the newest batch thread`; adapter removal/re-add contracts are `removes Discord reactions and permits the same reaction to be re-added` in `apps/core/test/unit/channels/discord.test.ts`, `removes Slack reactions and permits the same reaction to be re-added` in `apps/core/test/unit/channels/slack.test.ts`, and `clears every Telegram reaction dedupe key when removing one reaction` in `apps/core/test/unit/channels/telegram.test.ts`.
- Non-blocking continuation receipts at the loop seam: `apps/core/test/unit/runtime/message-loop.test.ts` — `acknowledges the newest provider message when continuation acceptance is %s` and `re-enqueues immediately when a continuation receipt never settles`; `apps/core/test/unit/bootstrap/live-recovery-coordinator.test.ts` — `finishes direct recovery routing when its continuation receipt never settles`.
- Same-card retry status (`retrying n/max`): `apps/core/test/unit/runtime/group-processing.test.ts` — `keeps the failing progress-card generation for retry count %i` and `treats maxRetries zero as terminal on the initial failure`; `apps/core/test/unit/runtime/group-progress-channel-sender.test.ts` — `keeps a dispatched retry status repairable after its sender retires`.
- Terminal progress converges: `apps/core/test/unit/runtime/group-progress-channel-sender.test.ts` — `keeps a stalled edit before terminal Done for the same card`, `restores a failed terminal desired payload after an older stall lands late`, and `does not reissue an undispatched superseded stall repair after an older send settles late`; Slack restart convergence is pinned by `lazily marks a prior-process Slack card stale and posts fresh work`, `cleans up prior-process Slack ownership before comparing reset generations`, and `posts fresh Slack work when the prior-process stale edit fails` in `apps/core/test/unit/channels/slack.test.ts`.

- Durable App event streaming: `apps/core/test/unit/control/sdk-transport.test.ts` — `yields only durable events while the tracker exposes generation invalidation`, `reconnects from the caller cursor without losing or replaying durable events`, `preserves one durable event for each event id without synthetic duplicates`, and `does not hide suppressed typing events or rewrite the reconnect cursor`. `sessions.stream` yields durable events; ask the tracker for current typing state.

- Determinism harness (LIVE-2-5): liveness suites assert provider-visible end
  state through `apps/core/test/harness/stateful-liveness-provider.ts` — final
  card text, final reaction set, one card, no duplicate post, concurrency
  ceiling — and assert never-happens invariants against its recorded history
  rather than the end state alone. The chain from admission to channel is
  covered by `apps/core/test/unit/runtime/liveness-flow.test.ts`.

Accepted residuals (LIVE-2, documented rather than fixed): a late-committing
stale typing event stays in the durable log but is inert, because consumers
discard it by sequence; an abandoned live-UX attempt evicted past the 30s/256
retention bound cannot be reconciled if its provider effect lands afterwards,
and eviction warns with route context; a Slack restart mid-turn can briefly
show the interrupted card alongside the fresh one — the stale-and-repost trade
chosen over cross-restart card continuity.

Maintenance: update this map whenever ambient-liveness flow tests are renamed or moved so the behavior contract continues to point at the exact exercising tests. When a test name claims a never-happens invariant or a specific transition strategy, assert it against the harness history — an end-state assertion alone will pass on a flicker that is later corrected.

## Attachment failures: cause to test

Every attachment-fetch failure is classified once, in
`application/attachments/attachment-failure.ts`. That function is the ONLY place
a cause or its user-visible sentence is chosen — adapters supply evidence, never
copy — and it is where the single warn log is emitted.

Each cause, and the test that exercises it (suite file in parentheses):

- `permission_scope` — the reported scenario (missing `files:read`, any file
  type): the user gets the permission sentence and operators get exactly one
  `permission_scope` warn. Classification + copy: `maps evidence to
permission_scope copy` and `emits only the allowlisted log fields`
  (`attachment-failure.test.ts`). Adapter emits evidence, never copy: `emits
explicit files:read scope evidence for Slack missing_scope`
  (`slack-historical-attachment-fetcher.test.ts`). End to end through the
  resolver: `keeps missing_scope unreachable and retryable without tombstoning`
  (`attachment-resolver.test.ts`).
- `not_visible` — `maps evidence to not_visible copy` (`attachment-failure.test.ts`);
  adapter taxonomy row (`slack-historical-attachment-fetcher.test.ts`).
- `deleted` — `maps evidence to deleted copy` (`attachment-failure.test.ts`);
  `refuses an existing tombstone without a provider call`
  (`attachment-resolver.test.ts`).
- `too_large` — `maps evidence to too_large copy` (`attachment-failure.test.ts`);
  `refuses an over-cap stream through the 50 MiB writer limit and persists
nothing` (`attachment-resolver.test.ts`).
- `rate_limited` — `maps evidence to rate_limited copy` (`attachment-failure.test.ts`);
  SDK error preserved and an HTML-shaped 429 classified before the HTML fallback
  (`preserves an SDK rate-limit error as rate-limit evidence`, `classifies an
HTML-shaped 429 as rate limited before the HTML fallback`,
  `slack-historical-attachment-fetcher.test.ts`; `returns rate-limit copy for a
Slack HTML-shaped 429 response`, `carries a Slack SDK 429 status into the
emitted warning`, `attachment-resolver.test.ts`).
- `timeout` — `maps evidence to timeout copy` (`attachment-failure.test.ts`); a
  genuine runner wait-expiry (not a malformed response) gets the timeout copy
  (`attachment-open.test.ts`); and one shared open logs the timeout exactly once
  across every stale-retry topology (`logs one timeout when the owner and a
joined waiter both expire across a stale retry`, `logs one timeout when a
stale retry joins an F2 flight already in progress`, `still logs the timeout
when the earlier joiner expires before the F2 owner settles`, and `ends a
stalled provider call before the runner timeout and clears single-flight state
for retry`, `attachment-resolver.test.ts`).
- `transport` — `maps evidence to transport copy` (`attachment-failure.test.ts`);
  an authorization HTTP status (401/403) is `unknown`, never transport
  (`attachment-resolver.test.ts`).
- `unknown` (legacy fallback) — conservative evidence (`incapable`, `not_found`,
  `unknown`, any unexpected throw) stays on the legacy sentence: `keeps
conservative evidence on the legacy copy`; a bare authorization signal from a
  non-Slack provider must not become a scope claim: `does not turn another
provider bare authorization evidence into a scope claim`
  (`attachment-failure.test.ts`).

- No two causes share a sentence: `keeps all named cause sentences distinct`.
- Logs rebuild an allowlisted record and never accept or retain the raw error:
  `emits only the allowlisted log fields` and
  `logs a thrown open once without retaining any raw error data`.

Maintenance: a new cause needs a row in the copy table, a distinct sentence, and
a falsifier that fails if it is classified from evidence that cannot prove it. A
confidently wrong cause is worse than `unknown`.

## Rules

- Keep runtime imports aligned with the split domains under `apps/core/src/` rather than rebuilding root wrapper modules.
- Service changes must keep `ops/bootstrap.sh`, `ops/launchd/com.gantry.plist`, and runtime diagnostics consistent.
- CLI onboarding code in `apps/core/src/cli/` must remain runtime-home based (`GANTRY_HOME`) and must not assume repo cwd.
- Keep prompt rendering separate from side-effect modules so onboarding behavior stays testable.
- `gantry` CLI commands should return actionable plain-English recovery guidance instead of raw startup failures.
- Setup and doctor guidance must name concrete operator blockers when they are
  common in hosted deployments: IPv4-capable managed Postgres endpoints, custom
  CA bundles, Slack Socket Mode scopes/App Home DM settings, and Linux sandbox
  packages such as `bubblewrap`, `socat`, and `ripgrep`.
- When path-sensitive code changes, update the matching tests under `apps/core/test/**` in the same change.
- Test balance (adopted 2026-09-30): use fast, numerous unit cases for pure rules and decisions, such as trigger decisions, parsers, and the steering inbox.
- Postgres integration is the main proof for storage, consumption, migration, and recovery contracts.
- Use the real runtime and Postgres with a fake channel and runner for exactly one automated end-to-end test per user-visible behavior promised by a story's Done-when (for example, a burst gets one reply or a restart loses nothing), not per function. Pure deletions, config, and docs changes need no end-to-end test.
- A small fix needs no end-to-end test. Prove it at its real boundary: a Postgres integration test, or a channel or runner test with only the external platform or model faked.
- End-to-end tests run nightly, not at close or in PR CI. A named end-to-end test in `apps/core/test/e2e/` counts as the proof in review.
- Give each behavior one owner test at the strongest level that can observe it; do not replay the same scenario at every layer. Name story end-to-end cases up front in the task table's Tests column.
- Run live Slack or Telegram checks only when the owner asks.
- Integration tests for runtime features must use shared harnesses under `apps/core/test/harness/`; DB-backed cases must guard on `GANTRY_TEST_DATABASE_URL` and isolate schemas.
- Run `npm run test:integration:postgres` for DB-backed feature work. Use a disposable Docker Postgres container for each task, enable `vector` and `pg_trgm` before migrations, pass its URL through `GANTRY_TEST_DATABASE_URL`, and remove the container after the check. A plain `npm run test:integration` is allowed to skip those suites when the local Postgres test URL is absent.
- When adding DB-backed outbound delivery coverage, include the suite in the `test:integration:postgres` script so the required database gate cannot silently omit it.
- DB-backed e2e coverage belongs in `apps/core/test/e2e/**` and must be included in `npm run test:e2e:postgres` so the required database gate cannot silently omit it.
- IPC/MCP stdio fixture tests that spawn child processes must drain stdout/stderr, use explicit timeouts with full-suite headroom, and include buffered child output in timeout errors.
- Claude Agent SDK boundary tests must stay hermetic: mock the SDK provider, assert generated options at the adapter boundary, and never require real Anthropic auth.
- Claude SDK `result` messages can encode provider auth or billing failures, including success-subtyped text such as `Invalid API key`; runner code must promote those to errors before writing channel-visible assistant output.
- Anthropic Claude execution lives under `apps/core/src/adapters/llm/anthropic-claude-agent/`; host spawn must use the provider-neutral execution adapter contract instead of naming Claude runner paths, config dirs, model env vars, SDK session options, or materializer helpers directly.
- Provider adapter registration must be explicit at bootstrap/composition; do not hide provider coupling behind concatenated dynamic imports from runtime or memory code.
- Execution adapters may project provider process metadata such as `modelCredentialEnv`, but must not patch host-owned authority or continuity fields such as allowed tools, selected MCP servers, session id, chat id, or thread id after runtime validation.
- Claude runtime materialization owns generated Claude config paths and protected-path projection; host spawn code should consume the execution adapter result instead of naming `.claude` settings or skills as durable inputs.
- Anthropic Claude runtime materialization must receive the exact selected Gantry skill ids for the run. No selected skills means `query({ options: { skills: [] } })`; Browser may add only the generated `gantry-browser` skill when the canonical Browser capability is selected. Do not materialize bundled or artifact skills merely because they exist on disk or are enabled elsewhere.
- Anthropic and DeepAgents selected-skill runs must both resolve installed skill
  artifacts through `apps/core/src/application/skills/selected-skill-projection.ts`.
  Adapters may only translate that projection into runner-native scratch input:
  Claude `CLAUDE_CONFIG_DIR/skills` or DeepAgents virtual `/skills/**`. Generated
  `.llm-runtime` paths are disposable and must not be used as install truth.
- Claude Agent SDK boundary env assertions must include `GANTRY_MEMORY_IPC_ACTIONS_JSON` in MCP server env (capability allowlist projection) and keep it out of top-level SDK process env.
- Control HTTP route changes must have route-level coverage for encoded ids, app ownership checks, and pre-mutation authorization.
- Control API bearer auth is JSON-only: use `GANTRY_CONTROL_API_KEYS_JSON` entries with explicit `kid`, `token`, `appId`, and `scopes`; do not reintroduce `GANTRY_CONTROL_API_KEY` or implicit all-scope local auth.
- Agent admin changes must show selected capabilities and bound conversation policies. The same agent can span Slack, Teams, Telegram, or Web, but sender policy, trigger policy, and approval authority stay on conversation ids.
- Persist canonical provider ids (`telegram`, `slack`, `teams`, `app`) in provider connections, messages, and participants. Short tokens such as `tg:` and `sl:` are JID prefixes only; normalize them before permission or membership checks.
- External ingress `session_message` dispatch must register the session group before enqueueing message checks; ingress and control adapters should share the same session interaction intent.
- External ingress target policy must mirror dispatch precedence: when `sessionId` is present, authorize only against `sessionIds`; use `conversationIds` only when no `sessionId` was supplied.
- SSE route writes that wait for backpressure must also unblock on response close/error and release subscriptions/active counters.
- Periodic external ingress retention and recovery sweeps must be bounded per timer tick; do not delete or update an unbounded backlog in one maintenance pass.
- MCP server changes must keep third-party servers behind approved Postgres definitions and agent bindings. Do not load `.mcp.json`, Claude user/project settings, raw stdio commands, or raw credential env as product truth.
- Third-party MCP materialization must fail closed for non-HTTPS/private/local URLs, remote hosts that resolve to private/link-local/loopback/multicast/metadata ranges, unsandboxed stdio templates, and missing Gantry Credential refs.
- Treat MCP `allowedToolPatterns` as an enforced allowlist, not metadata. Auto-approved MCP tools must remain a subset of the allowed tools, and same-channel rebinds must preserve any existing admin permission policies unless an admin explicitly replaces them.
- Agent-requested MCP credential needs are labels only. Never let the agent select arbitrary env keys; map them into server-scoped Gantry Credential refs before approval and materialization.
- MCP runner handoff files contain resolved credentials. Write them only after spawn preconditions pass and remove them in host cleanup paths; `npx-package` stdio templates may accept only one safe npm package argument.
- Resolved third-party MCP credentials must not be serialized into long-lived process env; use a private per-run handoff and keep SDK tool env sanitized.
- Host spawn must treat `selectedMcpServerIds` as the per-run third-party MCP allowlist. If the list is empty, do not resolve MCP Gantry Credentials or materialize active MCP bindings from storage.
- Broker model proxy values must not be projected into tool subprocesses. The SDK process receives model credentials only through `modelCredentialEnv`; approved Bash, skill, local CLI, script, and MCP stdio tool calls receive loopback egress proxy and neutral TLS trust aliases through provider-neutral `toolNetworkEnv`. Keep provider tokens and broker proxies out of tool subprocesses. `NO_PROXY` is compatibility only, not a safety boundary.
- Model-provider credentials are shared Model Access credentials. Resolve chat runs, subagents, memory, and jobs through the reserved `gantry-model-access` broker profile with `purpose=model_runtime`; do not add per-agent or `main-agent` fallback model credential bindings. Tool/API credentials must use `purpose=tool_capability` with explicit agent/capability context.
- Cloud Model Access modes such as Bedrock role/profile, Bedrock Secrets
  Manager refs, Vertex ADC, and Vertex Secret Manager refs are not simple API
  keys. Add them through registry credential modes, explicit gateway auth
  strategies, host-side signing/token/secret-ref resolution, and gateway tests
  as documented in `docs/architecture/credential-management.md`; never project
  AWS or Google raw credentials into runner/tool env or `settings.yaml`. Update
  focused coverage where behavior changes: `core/model-provider-registry.test.ts`,
  `core/model-credential-service.test.ts`, `core/gantry-model-gateway.test.ts`,
  `control/credentials-routes.test.ts`, `control/openapi.test.ts`,
  `cli/setup-credentials.test.ts`,
  `adapters/deepagents-credential-validation.test.ts`, and
  `adapters/deepagents-model-factory.test.ts`.
- Agent-facing broker failures must include a short cause, broker health/recovery guidance, and avoid leaking raw credential values; browser launch/status may expose broker health metadata only for broker-backed semantic capabilities.
- Browser is one durable capability: `Browser`. Runtime projects it into first-party Gantry MCP gateway tools: `mcp__gantry__browser_status`, `mcp__gantry__browser_open`, `mcp__gantry__browser_inspect`, `mcp__gantry__browser_act`, and `mcp__gantry__browser_close`; do not persist concrete browser subtool names as authority.
- Host spawn must fail closed on host-private browser backend allowed-tool rules and projected `mcp__gantry__browser_*` allowed-tool rules inherited from persistence; do not silently strip or canonicalize stale browser grants. Browser actions go through signed per-tool Browser IPC.
- Host-private browser backend MCP rules and projected Gantry browser gateway tools are stale or runtime-only names. Reject them anywhere persistent/readable agent tool rules are accepted, including settings, request_access persistence, and inherited scheduler job policy; persist or select canonical `Browser` instead.
- Agent requests for browser automation through `request_skill_install` or `request_mcp_server` are wrong-lane requests; return guidance to request the canonical `Browser` capability via `request_access` (`target.kind=capability`) instead of recording a skill or third-party MCP review.
- `capability_status` must list unselected Browser as requestable with `permissionKind=tool toolName=Browser toolCategory=browser temporaryOnly=false`, while keeping Browser out of native SDK `availableTools`; selected Browser exposes first-party projected Gantry browser gateway tools, not raw backend MCP tools.
- Autonomous scheduler jobs resolve target-agent tools, skills, and MCP servers at run time. When a scheduled run hits a missing tool permission, use the same signed permission IPC path as interactive agents; `Allow once` resumes the current tool call, and `Allow for future`, when offered, updates the target agent capability binding, mirrors `settings.yaml`, and resumes the current run.
- Autonomous scheduler jobs activate only after setup readiness passes. Store declared `toolAccessRequirements`, `requiredMcpServers`, and structured `setup_state` on the job metadata path; keep `pause_reason` to `Setup required` and expose redacted blockers through API/CLI/MCP visibility instead of logs.
- Scheduled Browser job readiness must derive the Browser profile from the runtime workspace folder and conversation id, matching live run profile names such as `c-main_agent-...`; never derive it from canonical `agent:` ids or any external Chrome profile.
- Tool Access Requirements are preflight-only access checks, not must-use assertions and not job-owned authority. Validate them through the shared helper, publish `job.setup_required` evidence when access is missing, and never fail a completed run merely because an available tool was unused.
- Scheduled-job runner event forwarding must keep allowlisted `runtimeEvents` durable, including task notifications, permission lifecycle events, sandbox blockers, tool activity, and heartbeats. Do not regress the execution adapter to heartbeat-only forwarding.
- Scheduler jobs have no separate durable tool authority surface. Browser access is requested and persisted as the canonical selected `Browser` agent capability, and the runtime projects it to `mcp__gantry__browser_*` tools when that capability is available for a run.
- Scheduler stale-lease cleanup must return the released job/run ids and route timed-out runs through terminal evidence delivery: runtime events, concise outcome notification, and `notified_at` after successful delivery. Do not let repository-only timeout updates be the final user-visible state.
- Browser job activity events for scheduled jobs must resolve the job's control app session before publishing; never publish app-owned job browser events under the default app unless the job has no session.
- Browser IPC polling must stay outside the main watcher hot path: hand off browser tool requests asynchronously with a bounded in-flight limit, keep backend clients lazily connected and closed on shutdown/profile close, and keep `runtime/ipc.ts` under the local line-count ratchet by moving owned subflows into runtime helper modules.
- Browser launch must not call the private resize backend. The headed launch size belongs in Chrome launch args such as `--window-size=1280,900`; explicit user-requested resize remains a separate browser IPC action after a page target exists.
- Browser launch must use an explicit nonzero loopback CDP port rather than `--remote-debugging-port=0`; Chrome exposes `navigator.webdriver=true` for port `0`. Do not use `--disable-blink-features=AutomationControlled` in the visible headed launch path because Chrome can show it as an unsupported command-line flag.
- Browser screenshot calls with `filename` must return a compact file reference, not inline base64 image content. Browser result hygiene must sanitize internal Chrome targets from every projected browser tool response because "Open tabs" blocks can appear on page-driving results, not only tab listings; target cleanup and launch flags are safety nets.
- Tool access inspection is single-cut: expose the canonical `toolAccess` object for jobs from inherited target-agent capabilities, and mirror persistent agent approvals to readable `agents.<id>.capabilities` settings entries.
- `settings.yaml` agent sources and capabilities are separate. `agents.<id>.sources` may attach approved skills, MCP servers, built-in tools, adapters, and local CLIs, but does not provide execution authority by itself. `agents.<id>.capabilities` is the only durable allowed-capability list and must contain approved capability ids plus immutable versions.
- Runtime must reject legacy agent grant fields such as `tools`, `skills`, `mcp_servers`, `tool_ids`, `skill_ids`, `mcp_server_ids`, and nested legacy capability buckets instead of rendering or reconciling them as compatibility state.
- Semantic tool capabilities persist as reviewed, source-neutral capability ids such as `acme.records.append`; runtime may expand them to scoped `RunCommand(...)`, MCP tools, skill actions, or adapter rules, but user prompts, API, MCP, and job recovery must keep the reviewed capability name primary.
- User-defined local CLI capabilities must be reviewed through `request_access` (`target.kind=capability`) with `source: local_cli`, pinned executable path/version/hash, scoped command templates, auth preflight, denied env overrides, and protected credential/config paths. They remain draft-only and must not project to runnable Bash until a runtime gate verifies those bindings per invocation. Never persist broad `RunCommand(cli *)` or `Bash(cli *)` as a substitute.
- Reviewed local CLI capabilities may need user-scoped credential discovery such as home/config directory lookup. Carry that as generic, OS-neutral runtime policy metadata from the selected tool catalog item, using path hints like `~`, `$HOME`, `${XDG_CONFIG_HOME}`, `%APPDATA%`, or `%LOCALAPPDATA%`; do not hardcode a CLI name, OS, account, email, or command string in host spawn.
- Agent capability truth must sync both ways: settings-side `agents.<id>.sources` and `agents.<id>.capabilities` changes reconcile Postgres immediately by replacement, while Control API/admin-side capability writes must export readable projection back into `settings.yaml` before returning.
- Restart sync is mandatory for settings-owned agent/conversation state. Control API, CLI, and approved agent/admin-tool mutations to agent capabilities, provider connections, conversations, sender policies, control approvers, triggers, `requires_trigger`, or agent-conversation bindings must write the same nested shape to `settings.yaml` immediately; Postgres and live route rows are restart projections, not the only durable copy.
- App-owned scheduler jobs must authorize and resolve inherited tools through canonical `session_id`/control-session ownership only. Treat `linked_sessions` as delivery/routing metadata, never as app ownership truth or an app-id fallback.
- Live same-run tool approval rules are IPC security state. Store them under private directories/files and reject invalid run handles instead of normalizing or traversing paths.
- IPC response signing is per runner process. Every agent-originated IPC request that expects a signed response must carry the run's `responseKeyId`, and host responses must sign by that key id instead of looking up mutable agent/thread scope state; long-running calls such as `scheduler_wait_for_events` can outlive newer runs for the same conversation.
- Scoped scheduler job tool rules must be registered in `apps/core/src/shared/tool-rule-matcher.ts` with allow/deny tests before use. New native SDK tools are fail-closed until the evaluator knows the tool name and scoped input fields; MCP rules remain exact `mcp__server__tool` or wildcard `mcp__server__*`.
- Script-path command rules such as `RunCommand(/path/to/job.py *)` may match direct execution and safe Python interpreter execution (`python`/`python3 /path/to/job.py ...`), but must keep inline interpreters such as `python3 -c` and shell substitutions denied unless separately approved.
- Agent-facing scheduler MCP create/update tools must accept routing only through canonical `execution_context` and `notification_routes`; do not add top-level `linked_sessions`, `deliver_to`, `thread_id`, `session_id`, or `workspace_key` aliases. Threads/topics are delivery metadata only and must not provide scheduler visibility or run authority.
- Scheduler list paths must not pass `threadId: undefined` into repository filters; undefined means no thread filter, while `null` is the explicit unthreaded-only filter.
- Scheduler list/recent query predicates over `jobs.target_json` must stay index-aligned: use expression predicates for `executionContext.workspaceKey`/normalized `threadId` and containment predicates for `notificationRoutes` instead of per-row `jsonb_array_elements` scans.
- Provider session resume lookup is a hot path in `getAgentTurnContext`; keep `provider_sessions(agent_session_id, provider, status, updated_at DESC)` indexed when changing provider session schema or lookup predicates.
- Do not expose scheduler MCP list filters that the host will ignore. If an MCP tool is always scoped to the authenticated conversation, keep agent-facing schemas scoped the same way.
- `scheduler_wait_for_events` is a long-polling contract, not an immediate list alias. It must wait until matching events arrive or the requested timeout expires, and a five-minute wait must stay within the host IPC long-running path.
- Claude SDK `allowedTools` only auto-approves; it does not hide tools. Use runner-owned `tools` for available built-ins, `disallowedTools` for unsupported Claude Code built-ins, and `GANTRY_MCP_TOOL_NAMES_JSON` to keep duplicate or unselected Gantry MCP schemas out of agent context.
- Built-in Gantry MCP server config must set an explicit SDK `timeout` that covers IPC-backed tools such as memory, browser, and scheduler calls; do not rely on SDK defaults.
- Keep the Claude SDK `Skill` tool available, but treat `query({ options: { skills } })` as the live session authority: live agent runs must pass the exact materialized Gantry skill names, and memory/slash helper queries must pass `skills: []`. Filesystem materialization and `skillOverrides` are defense in depth only; do not rely on omitted `skills` to hide Claude Code native skills/commands such as `commands`, `init`, `review`, `security-review`, `dream`, `schedule`, `batch`, or `claude-api`.
- Claude native SDK tools such as `Read`, `Write`, `Edit`, `Bash`, `Agent`, `WebFetch`, and `WebSearch` are Anthropic harness projections only. Do not seed or expose them as durable Gantry catalog capabilities; durable Gantry authority must be reviewed source-neutral capabilities such as `browser.use`, exact Gantry admin MCP capabilities, reviewed skill/MCP/CLI/adapter capabilities, or scoped `RunCommand(...)` fallback bindings behind a capability.
- Owner-app job run/event listing must start from the app-owned control session route and join into jobs/runs/events; do not implement app scoping by scanning global recency pages and applying correlated ownership checks.
- Memory tuning knobs are settings-owned. If env keys are rejected by preflight, the exact replacement field must exist in `settings.yaml`, the runtime snapshot, defaults, renderer, validation/docs, and tests.
- Host runner sync code must work with npm workspace hoisting and installed package layouts; do not assume `packages/agent-runner/node_modules` exists.
- Files under `apps/core/src/app/bootstrap/` own composition and wiring only; runtime behavior must live in `runtime/`, `jobs/`, `session/`, `platform/`, `messaging/`, `memory/`, or infrastructure modules.
- Bootstrap helper splits must preserve existing architecture boundaries: keep helper modules dependency-injected and avoid introducing new direct adapter/channel imports in newly created bootstrap files.
- Channel provider catalog flags must match executable behavior: do not advertise `install` or `discover` unless the CLI/control path can actually perform setup or discovery, and document any remaining runtime adapter seam explicitly.
- Shared delivery error markers used by channel adapters and runtime/job settlement belong in provider-neutral domain modules, not under `runtime/`, so adapters do not import runtime internals.
- Permission approval suggestion synthesis must share the same validator as persistent permission writes. SDK `Bash` is the intentional exception to generic exact-tool suggestions: durable command authority is stored as `RunCommand(...)`, parsed argv-leaf based, must not synthesize stateful leaves such as `cd`, and must not widen absolute path arguments into wildcard scopes.
- Native SDK tool availability is not authorization. The runner may expose permission-gated SDK tools such as `Bash`, `Write`, and `Edit` in `tools` so same-run approvals can bind, but `allowedTools`, `canUseTool`, live run-scoped permission rules, and scheduled-job policy remain the authoritative gates.
- `permissions.yolo_mode` is the settings-owned denylist backstop for auto-approval paths. Merge shipped command and path rules with user entries. On a match, emit `permission.yolo_denylist_hit`, skip auto-approval, and return to normal explicit approval where the runner can prompt; otherwise deny explicitly. `enabled: false` disables this backstop.
- Tool execution policy is canonical in `apps/core/src/shared/tool-execution-policy-service.ts` so the standalone SDK runner can package it. Claude `PreToolUse`, SDK `canUseTool`, scheduler job rules, and browser/MCP projections must classify action target and mutation intent before allowing, denying, or requesting approval; do not add target-blind protected substring guards in runner adapters. Host-direct scheduler scripts remain disabled until they run inside an equivalent OS sandbox.
- `SandboxNetworkAccess` must stay an SDK-internal, short-lived run token check tied to an approved tool use with a matching parent tool-use id or, for scheduled jobs only, to a parentless SDK network prompt that arrives immediately after the same principal's approved Bash/RunCommand invocation and matches a host hash derived from that latest run-local token. It is never a selected or persistent tool capability, and audit payloads must log only redacted tool-use ids, approved tool names, host hashes, input hashes, TTL/expiry, and the decision.
- Protected capability denial is target-based and fail-closed for shell commands that reference protected paths. Deny direct writes or shell access to `.mcp.json`, provider MCP/settings projections, skill capability files, symlinked protected targets, and `claude mcp add/remove/reset*`; only preserve explicit text-payload exceptions such as issue/PR bodies that mention those terms without targeting them.
- Autonomous scheduler recovery for missing tools must fail fast with the same request tools agents use, such as `request_access` (`target.kind=capability|run_command`), `request_skill_install`, `request_skill_proposal`, or `request_mcp_server`; approvals update the target agent capability bindings and `settings.yaml`.
- Scheduler setup/permission blockers should create one deduped job `recovery_intent` and queue a bounded target-agent recovery turn in the canonical execution conversation/thread; generic job failures stay lifecycle notifications unless they carry structured setup or permission recovery metadata.
- Persistent permission approvals for scheduler blockers must re-run setup readiness for matching `Setup required` paused jobs, reactivate and queue only after shared readiness passes, and send a receipt that names queued or still-blocked jobs.
- Permission approval timeout must stay human-scale by default (300000ms), resolve `PERMISSION_APPROVAL_TIMEOUT_MS` before `GANTRY_PERMISSION_TIMEOUT_MS`, and preserve runtime `.env` fallback for shared timeout consumers.
- Permission approval prompts and receipts must stay scan-readable and auditable: format tool inputs with typed sections, show long commands with head/tail truncation, keep persistent rules in Details/audit using safe rule summaries, and keep receipts tied to the exact approved action.
- If a native permission prompt hides full command/diff/settings details behind a channel action, persist the redacted full-view payload with the durable pending interaction or keep a visible inline fallback; approvers must not be able to approve after restart without inspectable evidence.
- Keep the architecture simple, do not over complicate
- MCP source inventory, requestable semantic capabilities, and selected
  `capability:<id>` authority must stay separate in runner projections.
  Attaching an MCP source or listing a capability in the catalog must not hide
  `request_access`; duplicate source/capability requests should be rejected by
  the request tool handlers using selected authority checks that include both
  startup configured tools and live tool rules for the active run.
- Search Anthropic SDK in node modules and do not reinvent what already exists.
- User-triggered `/dream` in threaded Slack/Teams/Telegram topic routes must carry the active thread id into `runDreamingForGroup`/`triggerDreaming`; maintenance dedupe keys should include thread scope only for thread-scoped runs, while background/system dreaming remains group-scoped.
- Outbound delivery settlement must reject receipt rows whose `deliveryId`/`itemId` do not match the authenticated claim target, and recovery dispatch must always send to canonical delivery `conversationId`/`threadId` while treating provider destination hints as conflict checks only.
- Outbound recovery destination resolution must return routable provider-prefixed JIDs from canonical conversation metadata; when control-discovered conversations store raw external ids (for example Slack `C123`), derive the prefix from the provider connection and treat raw payload hints as equivalent to the canonical prefixed destination.
- Outbound recovery destination resolution and desired-state/discovery conversation ids must fail closed on explicit provider-prefix mismatches (for example `tg:` id on a Slack provider connection), and retry-tail provider metadata must pass through a strict allowlist sanitizer before any durable storage or API exposure.
- Cross-app outbound recovery claims must fail closed for external provider destinations when dispatch adapters cannot prove provider-connection identity; only internal `app:` session destinations may be recovered cross-app.
- Outbound recovery provider checks must normalize control-plane `control-http` app-session destinations to the internal `app` channel provider before comparing against channel wiring provider ids.
- Destination-hint normalization for outbound recovery must treat colon-containing hints with a non-alphabetic first segment (for example `19:...`) as raw provider ids and prefix them from the canonical destination before conflict checks.
- Channel wiring durable-send semantics are split: fail closed before provider send when `pending` persistence fails for required durability; after a visible provider send, if durable `sent` persistence fails, surface an ambiguous durable-delivery outcome, attempt to mark the row `partially_sent`, and never classify it as a provider failure or blindly retry the full payload.
- When a visible provider send succeeds but durable `settleSent` fails, immediately attempt a claim-token-authenticated durable `partially_delivered` settlement before throwing ambiguity; recovery and `claimDueDeliveryItems` must never blindly redispatch that potentially visible payload.
- Expired initial live-send first-attempt claims (reserved before provider dispatch) must be treated as ambiguous and non-auto-retryable; recovery claim paths must not blindly reclaim/redispatch them without proven provider idempotency evidence.
- Expired outbound `claimed` rows are non-retryable ambiguity by default in this repo: quarantine them as `partially_delivered` before claim selection, and only reclaim expired claims if provider-backed idempotency is explicitly implemented and tested.
- Expired outbound `claimed` row quarantine must stay bounded (`LIMIT` + `FOR UPDATE SKIP LOCKED`) and rely on the claimed-expiration partial index; never run an unbounded sweep before bounded claim selection.
- Retry-tail destination metadata for Slack `channelId` and Telegram `chatId` must be canonical-destination validated; mismatched ids must be omitted from persisted retry-tail payloads rather than trusted.
- Required channel sends must reserve durable outbound-delivery state (delivery + claimed item) before provider dispatch; message-row projections are not the gate for required-durability dispatch decisions.
- When a channel adapter throws `PartialMessageDeliveryError` with `retryTail`, persist that tail metadata durably and route suffix-only recovery through outbound delivery without creating nested legacy pending/sent rows.
- If retry-tail persistence for a visible partial send fails, surface an explicit incomplete/ambiguous durable-delivery outcome instead of implying recovery is available.
- Slack streaming fallback partial retries must persist `retryTail` as only the unsent fallback parts; never include already delivered fallback text.
- Telegram group stream final-edit failures after a visible head message must not resend the full rendered buffer; deliver only unsent overflow tails when possible, otherwise raise branded partial delivery with retry metadata only for provable unsent suffixes.
- Telegram MarkdownV2 escaping must treat `_`, `*`, and `~` as literal by default; preserve marker spans only when the caller explicitly marks formatting context.
- App channel runtime events must keep `canonicalText` metadata non-content and bounded (length/bytes/hash/content flags only), and never include plaintext previews or a second full copy of the event `text` payload.
- `ChannelWiring.sendProviderMessage` is recovery-only: recovery paths must mint a channel-wiring opaque permit bound to the claimed outbound item/destination before dispatch, and non-recovery files must not call `createRecoveryDispatchPermit` or `sendProviderMessage`.
- Runtime provider-visible text streaming may send live deltas only after passing through the stateful user-visible stream sanitizer. Never send raw provider deltas directly; final streaming calls close the generation and flush sanitizer carry.
- Runtime progress/status/receipt dispatch may use provider progress sinks, but progress text must stay host-authored status only. Do not send model/provider deltas, provider session handles, or arbitrary assistant text through progress updates.
- Live message reaction acks are best-effort channel delivery hints. Use native provider message refs only, keep them out of durable authority. The early `seen` comes from the saved Slack event; the turn start adds it again from first provider-visible progress rather than live-turn claim.
- Runtime progress handles are turn-scoped by generation. Permission waits must pause active elapsed time and heartbeat updates, resume the same generation on prompt approval, and allocate a fresh generation only after background demotion or a new user turn.
- Channel streaming sinks must gate chunks by generation, clear old stream state on generation rollover, and seal the latest generation on reset/done so stale provider chunks cannot recreate visible output after `/new` or continuation.
- Channel progress adapters with persisted handles must let newer replace-only progress generations take over the existing handle while still dropping older generations; otherwise a restarted or multi-turn run can silently lose `Working`/`Waiting` updates.
- Runtime progress generation must stay separate from streaming-chunk generation. SDK success markers may advance streaming generations within a turn, but final progress such as `Done in N` must keep the active progress handle generation so follow-up receipts can be replaced.
- Runtime final progress such as `Done in N` must not be replace-only. Fast streaming can cancel the delayed initial progress before a handle exists, and terminal progress must still be allowed to create a final status.
- Runtime progress heartbeat elapsed-warning timestamps must initialize from the active turn start. Before starting a new queue turn, cancel any prior turn UI timers for that queue instead of relying on per-invocation cleanup to win races.
- Runtime shutdown must signal active interactive message runners with the normal IPC `_close` sentinel before waiting. Idle follow-up runners should exit through finalization so launchd restarts do not orphan stale progress handles or break provider-session continuity.
- Postgres expression indexes that include string constants must cast those literals explicitly (for example `'light'::text`) so fresh migrations do not fail with `data type unknown has no default operator class for access method btree`.
- Provider SDK session resume keys must be exact to the trusted runtime boundary: agent folder plus conversation JID, DM user id when applicable, and child thread/topic id. Never resume a provider `externalSessionId` from agent-folder-only state across DMs, channels, or sibling threads.
- Unsupported legacy continuity rows must fail closed; do not add runtime imports, backfills, or repair branches that turn old session ids or metadata-derived scopes into current `AgentSession` continuity.
- Runner logs must redact provider resume handles by field name, not only by value shape. Treat `sessionId`, `newSessionId`, `providerSessionId`, `externalSessionId`, `latestProviderSessionId`, and `session_id` as sensitive in raw stdout/stderr text, framed JSON, and structured log context.
- Runtime exception logging must preserve redacted `Error` type, message, code, cause, and stack details; never let structured runtime logs collapse thrown errors to `{}`.
- Scheduler terminal completion surfaces must redact provider resume handles before side effects. Apply redaction before writing `completeJobRun` summaries, `pause_reason`, lifecycle/runtime event summaries, and terminal scheduler notifications.
- Runtime live group output must use bounded user-visible accumulators for provider-visible delivery, redact provider resume handles after full-segment buffering, before channel formatting/streaming/fallback delivery, and before appending transcript summaries. Do not retain or join unbounded raw streamed deltas for provider-visible output.

## LIVE-1 Ambient-Liveness Behavior-to-Test Map

- Three-minute stall heartbeat: replace only the active progress card with
  `Still working`, suppress typing while stalled, and re-arm after output.
  - `runtime/group-processing.test.ts`: `edits the existing card once after 180s of silence, gates typing, and re-arms on output`
  - `runtime/group-processing.test.ts`: `holds the stall latch and typing suppression when the replace-only edit rejects`
  - `runtime/group-progress-heartbeats.test.ts`: `releases a definitive false without typing and retries after one stall interval`
- Discord typing sink: POST typing to the routed Discord thread; `false` is a
  no-op because Discord typing expires rather than being explicitly cleared.
  - `channels/discord.test.ts`: `posts typing to the Discord thread and ignores typing false`
  - `runtime/group-processing.test.ts`: `calls setTyping true before and false after agent run`
- Seen reaction lifecycle: a Slack message the employee will answer gets
  `seen` right after it is saved and acknowledged, before any lookup; the turn
  start adds `seen` once more as a no-op. `seen` stays through the reply, with
  no swap in any provider.
  - `runtime/arrival-receipt.test.ts`: one table of rules, one reaction per message
  - `bootstrap/live-reaction-lifecycle.test.ts`: `keeps the seen reaction through a long turn`
- Continuation receipts: acknowledge the newest real provider message through
  the shared loop seam, regardless of whether the active turn accepts it.
  - `runtime/message-loop.test.ts`: `acknowledges the newest provider message when continuation acceptance is %s`
  - `runtime/message-loop.test.ts`: `does not acknowledge a synthetic continuation reference`
  - `bootstrap/live-recovery-coordinator.test.ts`: `acknowledges direct-route continuations for %s outcomes`
- Same-card retry status: keep the failing card generation and render
  `retrying n/max`; `maxRetries: 0` is terminal on the initial failure.
  - `runtime/group-processing.test.ts`: `keeps the failing progress-card generation for retry count %i`
  - `runtime/group-processing.test.ts`: `treats maxRetries zero as terminal on the initial failure`
  - `runtime/group-queue.test.ts`: `threads retry numbering and the configured maximum through every attempt`
- Teams typing and reactions remain deferred by decision 0033 until a real
  Teams client is available; Teams truthfully declares `reactions: none` in
  its `liveUx` capability (LIVE-2) — no advertised no-ops.
- Provider liveness truths (LIVE-2): Telegram replace-only edits never post a
  duplicate and reaction keys follow its replace-everything removal; Slack
  marks a prior-process card `Interrupted by a restart.` (keyed to a boot
  nonce, legacy state counts as prior-process, generation checks first) and
  posts fresh work to a new card; Discord resolves reaction targets exactly —
  threads never fall back to the parent, plain channels still resolve from the
  JID on a cold cache; batch turns acknowledge the earliest unseen message and
  carry that message's own thread.
  - `channels/telegram.test.ts`: `clears every Telegram reaction dedupe key when removing one reaction`
  - `channels/telegram.test.ts`: `replaces the cached Telegram reaction key after every successful add`
  - `channels/telegram.test.ts`: `returns false for a definitive replace-only edit failure without creating a duplicate`
  - `channels/telegram.test.ts`: `does not report a definitive first Telegram edit failure as success when a formatting retry would resolve`
  - `channels/telegram.test.ts`: `treats message is not modified as success when repairing an ambiguous landed edit`
  - `channels/slack.test.ts`: `lazily marks a prior-process Slack card stale and posts fresh work`
  - `channels/slack.test.ts`: `posts fresh Slack work when the prior-process stale edit fails`
  - `channels/slack.test.ts`: `rejects an older generation before prior-process Slack cleanup`
  - `channels/slack.test.ts`: `treats legacy Slack progress without ownership as prior-process work`
  - `runtime/group-processing.test.ts`: `backwards-scans a batch for the newest provider reaction target`
  - `runtime/group-processing.test.ts`: `carries the back-scanned reaction target thread instead of the newest batch thread`
- Turn liveness phase (LIVE-2): one controller owns
  `active | delivering | waiting | stalled | terminal`. Reaction admission and
  terminal restore share one scope, the first reaction cannot block turn start,
  typing refreshes during a normal delivery lease but never while stalled, and
  a stall recovery refreshes typing immediately rather than at the next
  heartbeat. Pause reasons separate interaction waits from turn-complete.
  - `runtime/group-liveness-state.test.ts`: `bounds and detaches a first reaction that never settles`
  - `runtime/group-liveness-state.test.ts`: `turns explicit typing off through a stalled failed delivery, then refreshes immediately after success`
  - `runtime/group-liveness-state.test.ts`: `refreshes typing during an active delivery lease until the lease expires`
  - `runtime/group-liveness-state.test.ts`: `orders a slow typing start before terminal off and ends typing off`
  - `runtime/group-liveness-state.test.ts`: `resumes typing after an interaction wait`
  - `runtime/group-liveness-state.test.ts`: `detaches a hung first-visible cleanup after the bound and keeps terminal progress fenced`
- Declared live-UX capability + dispatcher (LIVE-2): adapters declare
  `liveUx` (typing: none|expiring|explicit; reactions with exact|all removal
  and adapter-canonical target keys); one dispatcher serializes per target,
  bounds attempts, treats deadline-fired attempts as ambiguous, reconciles
  late settlements to the newest desired state, and owns the single
  rate-limit retry honoring provider retry-after in full.
  - `runtime/live-ux-dispatcher.test.ts`: `declares truthful built-in adapter capabilities without inferred operations`
  - `runtime/live-ux-dispatcher.test.ts`: `contains a throwing typing adapter so liveness cannot reject the turn`
  - `runtime/live-ux-dispatcher.test.ts`: `routes reactions and typing to the account that owns the route`
  - `runtime/live-ux-dispatcher.test.ts`: `reconciles a slow reaction add that lands after removal and grace`
  - `runtime/live-ux-dispatcher.test.ts`: `reconciles a slow terminal off that lands after a newer start and grace`
  - `channels/discord.test.ts`: `invalidates Discord reaction cache before failed forced add and remove repairs`
  - `channels/slack.test.ts`: `invalidates Slack reaction cache before failed forced add and remove repairs`
  - `channels/telegram.test.ts`: `invalidates Telegram reaction cache before failed forced add and remove repairs`
  - `channels/discord-live-ux.test.ts`: `keeps thread-less channels in distinct lanes`
- Provider-visible determinism (LIVE-2): the shared stateful provider fake
  records final card text, reaction sets, typing state, duplicate cards, and
  peak provider-mutation concurrency across the lifecycle and dispatcher
  suites. The flow proof crosses admission, lifecycle, wiring, and the channel
  boundary without pinning instant-success call order.
  - `runtime/liveness-flow.test.ts`: `flows admission through lifecycle and wiring to one terminal provider card`
  - `runtime/liveness-flow.test.ts`: `converges after failure, rate limit, and a slow stale typing settlement`
  - `runtime/liveness-flow.test.ts`: `reconstructs the real progress sender around restored provider state without duplicating the card`
- App (web session) typing is `explicit` on/off keyed to the durable lease
  generation; producer shutdown or lease loss starts a detached best-effort
  terminal off for every active thread without delaying capability removal or
  producer replacement. SDK consumers order and expire typing via the
  caller-owned `SessionTypingTracker`.
  `sessions.stream` yields durable events; ask the tracker for current typing
  state. Slack declares typing `expiring`, delivered as the thread status
  "is thinking…" (decision 2032), and skips it quietly for 10 minutes when
  Slack refuses it.
  - `channels/slack.test.ts`: `shows the thinking status in the reply thread and clears it at the end`
  - `channels/slack.test.ts`: `skips the thinking status quietly for 10 minutes after Slack refuses it`
  - `channels/app.test.ts`: `keeps a late stale typing event from overriding newer terminal off`
  - `channels/app.test.ts`: `partitions typing order by thread within one consumer`
  - `channels/app.test.ts`: `publishes terminal typing off for every active thread before disconnecting`
  - `channels/app.test.ts`: `continues producer shutdown when one terminal typing emit fails`
  - `channels/app.test.ts`: `detaches a terminal typing emit that never settles so a successor producer can start`
  - `channels/app.test.ts`: `seeds a cursor-restored tracker before rejecting an older producer generation`
  - `channels/app.test.ts`: `reports typing as off after the bounded staleness window`
  - `channels/provider-account-channel-connect.test.ts`: `disconnects the App producer when its durable lease is lost`
  - `control/sdk-transport.test.ts`: `yields only durable events while the tracker exposes generation invalidation`
  - `control/sdk-transport.test.ts`: `keeps a shared tracker's generation invalidation on its originating session stream`
  - `control/sdk-transport.test.ts`: `reconnects from the caller cursor without losing or replaying durable events`
  - `control/sdk-transport.test.ts`: `preserves one durable event for each event id without synthetic duplicates`
  - `control/sdk-transport.test.ts`: `does not hide suppressed typing events or rewrite the reconnect cursor`
  - `channels/app.test.ts`: `delivers terminal off from a replacement producer despite clock rollback`
  - `runtime/live-ux-dispatcher.test.ts`: `keeps concurrent Telegram topic typing in separate lanes`

Maintenance: when a liveness flow test above moves or is renamed, update this
map in the same change — it is the durable index of the user-visible contract.
