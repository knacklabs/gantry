---
reader: claude (opus), a subagent of this Claude Code session because forge.toml's tools is claude
read_at: 2026-12-22T09:44:54.569471+00:00
seconds:
read_hash: 6618d1bbcbe0f153e2a8433a2365ec6eb9d034c5
round: 1
passed: no
doc_seen: 6618d1bbcbe0f153e2a8433a2365ec6eb9d034c5
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation:
session:
loop_choice:
loop_reason:
read_bar: narrow
run_started_at: 2026-12-22T09:37:20.035940+00:00
run_ended_at: 2026-12-22T09:44:54.500851+00:00
---
# Cold read notes

Written by `forge read`. Under every blocking finding, write one disposition line, amend the
doc, then run `forge read <doc>` again until a round has no blocking notes. Notes marked
`Advisory:` are recorded without requiring a disposition or another round:

- `Disposition: cut` when the edit only removes or narrows plan text;
- `Disposition: defer` when the item moved to the spec's Out of scope;
- `Disposition: keep <one-line reason>` otherwise.

If a repair would add a table, column, flow, sign-in or question, defer it or ask the owner.

A finding inside What counts is cut or deferred. Keep one only when it falls outside that boundary
or is factually wrong or not worth the change, and give as the reason the Leave out line, the
missing Raise line, the cited fact that disproves it, why it is not worth the change, or the
human's `Decided:` line.

Only a genuine trade-off goes to the human, as a question with options.

## Round 1

1. Blocking: Under the T4 re-sync rule, emptying a server's allowed tools leaves attached employees still able to call the tools that were allowed before.
Raise: Security. The plan sets the catalog item to disabled and leaves bindings alone, but nothing at runtime reads the catalog item's status: resolveAgentToolRuntimePolicy / projectAgentToolRuntimePolicy (apps/core/src/application/agents/agent-tool-runtime-rules.ts:96-170) keep only bindings with status active and project the stored definition regardless of tool.status; listAgentToolAccessSnapshot (tool-repository.postgres.ts:198-210) joins tool_catalog on b.status = 'active' only; materializeReviewedMcpCapabilitiesLocked (mcp-tool-proxy-capabilities.ts:84-123) keeps the old patterns; with empty server patterns intersectMcpToolRulesWithSourceScopes and mcpToolNameAllowedBySourceScope (shared/mcp-tool-scope.ts:80) allow every tool, so isReviewedMcpToolAllowed still allows the old tools. T4's "from set to empty" case would fail, and the files needing change are not in T4's Scope. It also breaks the Capabilities window: replaceCapabilities (agent-capability-administration-service.ts:275-285) disables bindings the save leaves out and requireSelectableTools (:546) refuses a disabled catalog item.
Case: normal use - the owner clears a server's allowed tools to stop employees using it, and the employees keep calling those tools.
Gain 5, Work 3, Harm 4
   Disposition: keep - must prove T4: the "from set to empty" case in `apps/core/test/integration/mcp-attachment-capability.postgres.integration.test.ts` shows the server's catalog items disabled, the binding unchanged and no runtime access or reviewed tool left for the server, and the save-while-empty unit cases keep the binding through both save paths

2. Blocking: Recording point (f), a missing model login, cannot be wired inside T2's Scope, and no test proves it.
Raise: Test / Plan gap. createAgentCredentialBroker (agent-credential-broker-factory.ts:31-45) has no storage handle; the runtime builds it in app/bootstrap/runtime-app.ts:219-224, not in T2's Scope. T2's tests cover (c), (d), (e) only; nothing covers gantry-model-gateway.ts:405-410 credential_missing becoming a credential_missing:model:<providerId> row, and T3's e2e seeds the model item directly.
Case: normal use - an employee runs with no active model credential, and no item ever appears on Waiting on you.
Gain 4, Work 1, Harm 2
   Disposition: keep - must prove T2: the missing model login case in `apps/core/test/unit/core/gantry-model-gateway.test.ts` builds the broker through `createAgentCredentialBroker` with an `ownerAttention` recorder and records `credential_missing:model:<providerId>`, and `runtime-app.ts` passes that recorder where it builds the broker
