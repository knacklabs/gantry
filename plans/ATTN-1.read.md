---
reader: claude (opus), a subagent of this Claude Code session because forge.toml's tools is claude
read_at: 2026-12-22T10:05:52.739795+00:00
seconds:
read_hash: 428177289b6ebfda6dbf0ec2d1c8b43da520c21a
round: 2
passed: yes
doc_seen: 428177289b6ebfda6dbf0ec2d1c8b43da520c21a
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: 4143c63cd3aa20301bdda0b61aa83259f8851f43
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation:
session:
loop_choice: accept
loop_reason: round limit: builders must prove the open notes
read_bar: narrow
run_started_at: 2026-12-22T09:58:06.443469+00:00
run_ended_at: 2026-12-22T10:05:52.612175+00:00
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
   Disposition: cut

2. Blocking: Recording point (f), a missing model login, cannot be wired inside T2's Scope, and no test proves it.
Raise: Test / Plan gap. createAgentCredentialBroker (agent-credential-broker-factory.ts:31-45) has no storage handle; the runtime builds it in app/bootstrap/runtime-app.ts:219-224, not in T2's Scope. T2's tests cover (c), (d), (e) only; nothing covers gantry-model-gateway.ts:405-410 credential_missing becoming a credential_missing:model:<providerId> row, and T3's e2e seeds the model item directly.
Case: normal use - an employee runs with no active model credential, and no item ever appears on Waiting on you.
Gain 4, Work 1, Harm 2
   Disposition: cut

## Round 2

3. Blocking: When a server's allowed tools are emptied, or a server is deleted, every later settings sync fails, because the employee bindings to the now-disabled catalog items stay active.
Raise: Correctness / Plan gap. readableActiveCapabilities (apps/core/src/config/settings/desired-state-export-helpers.ts:71-90) exports every active binding regardless of catalog status; syncSettingsFromProjection -> exportCurrent -> importWorkstationSettings -> reconcile (restart-sync.ts:122-135, 156-215); validateDesiredStateCapabilityReferences uses listTools statuses active only (desired-state-capability-validation.ts:45-50); resolveAgentToolReference returns Unknown semantic capability (agent-tool-catalog-references.ts:252-259); partitionStoredRuleCapabilityErrors treats it as hard (stored-rule-capability-errors.ts:11-16) so the sync throws and rolls back, and startup in file-authority mode throws too (startup.ts:167-181). ensureAgentToolCatalogItem calls validateDurableAccessRule before :100 (agent-tool-catalog-references.ts:46-49). The plan needs a rule for how export, validator and reconcile treat a binding to a non-active item without losing the owner choice, plus tests that empty a server and delete a server with an approved request capability, each followed by syncSettingsFromProjection.
Case: normal use - the owner clears a tool server's allowed tools (or deletes a server that had an approved request), and the save and every later Console change that syncs settings fail with an invalid-references error.
Gain 5, Work 2, Harm 5
   Disposition: cut - fixed by the settings rule for non-active catalog items in item 3 (export unchanged, validator warns and adds no error, reconcile keeps the binding without ensureAgentToolCatalogItem, a missing item stays fatal), the delete revoking every binding to the server's items, the validator, reconcile and catalog-reference files in T4's Scope, and Postgres integration cases that empty a server (T4) and delete a server with an approved request capability (T5), each followed by the real syncRuntimeSettingsFromProjection.

4. Advisory: The save-path rule names the wrong first gate. A Capabilities save that includes a disabled item fails in resolveSelectedToolReferences with semanticCapabilityDefinitionsForAccess (active only) before ensureAgentToolCatalogItem or requireSelectableTools (agent-capability-skill-actions.ts:79-82; agent-capability-administration-service.ts:232-242; agent-access-document-replacement.ts:122-133; durable-access-policy.ts:241-250), so non-active bindings must be filtered out of input.capabilities first.
Case: normal use - the owner saves an employee's Capabilities while one attached server is empty and gets Unknown semantic capability.
Gain 3, Work 1, Harm 2
   Disposition: cut - non-active entries that already have an active binding are taken out of input.capabilities before resolveSelectedToolReferences and their bindings are passed to the repository unchanged and active; the plan names that function as the first gate, and a T4 Postgres case proves the binding stays active.
