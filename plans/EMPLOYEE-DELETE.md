# Delete an AI employee, with an Archives section

6 parts · Risks: permanent deletion of the data you choose · New moving parts: archive records for kept data

## What changes for you

- Each AI employee's Settings tab gets a Delete button. Offboarded employees can be deleted too. The default employee cannot be deleted, and its Settings tab says why.
- The delete confirmation names the employee and lets you choose what to delete. Each kind of data has a checkbox, all ticked by default:
  - Conversations and messages received through its own channel accounts: always ticked and can't be unticked. A tooltip on it says it is always deleted with the employee (the shared Tooltip component, shadcn Base UI tooltip).
  - Memory
  - Files and saved browser logins
  - Private skills
- What you untick is not deleted. It moves to a new **Archives** section in Settings, under the employee's name and the date it was deleted.
- These are always removed: its credentials and channel accounts (the tokens Gantry saved for them), its settings entry, schedules, webhooks, conversation links, open approval requests and remembered approval choices.
- Activity and audit history always stay. So do credentials, tools, model keys and MCP servers that other employees use.
- In Archives you can see what was kept for each deleted employee, and permanently delete any part of it, or all of it. Archived data cannot be restored.
- Gantry does not change tokens stored outside it (environment variables or AWS Secrets Manager) or the bot apps in Slack or Telegram. To make a token unusable, revoke it on that platform.
- An employee cannot be deleted while it is doing work. The console says to disable it first and try again when it is idle.

Design: none (no new layout: the delete confirmation reuses the existing availability confirmation with the shared checkbox list, and Archives reuses the Settings page layout and the shared table and confirmation used on Roster and Tools)

## Why

Offboarding stops an AI employee but keeps its secrets and stored data. The console cannot remove an employee completely, or let a person keep some of its data on purpose.

## Done when

1. **A person can delete any AI employee except the default one from its Settings tab, choosing what to delete in a confirmation that names the employee. Cancel changes nothing.**
2. **Ticked data is deleted. Unticked data is kept and listed in Settings → Archives under that employee. Its credentials, channel accounts, and conversations and messages from those accounts are always deleted.**
3. **After deletion the employee is gone from the Roster, gets no new messages or scheduled work, and does not come back after a settings reload or restart.**
4. **In Archives a person can view what was kept for each deleted employee and permanently delete any part of it or all of it.**
5. **The console confirms a successful deletion. If deletion is refused or fails before it is saved, the console says why and nothing changes. If leftover files can't be removed, the console says so and names them.**

## Risks

- Deleting permanently removes the employee's credentials and the data you tick, and deleting from Archives is permanent too. Neither can be undone.
- If the employee's Slack or Telegram connection is open, it stays open until the next restart, with its token in memory. No employee answers through it.
- Browser logins already unpacked on a worker's own disk, and logins from conversations the employee left earlier, can't be traced to it and stay.

Decided: Archives lets you view and permanently delete kept data; no restore (owner choice).
Decided: credentials and channel accounts are always deleted, never archived (owner choice).
Decided: conversations and messages from its own channel accounts are always deleted; shown ticked and locked with a tooltip (owner choice).

## For the builders

### Done-when details

1. The Settings tab's Availability panel (`apps/web/src/features/agents/components/agent-settings.tsx`) gets a separate "Delete AI employee" section for active, paused and offboarded employees.
   - Default employee: `agentView` (`apps/core/src/control/server/routes/browser-agents-helpers.ts`) returns `isDefault: true` for `agent:main_agent`, the `DEFAULT_AGENT_ID` in `apps/core/src/adapters/storage/postgres/seeds.ts`. For that employee the section shows a disabled button and "The default AI employee cannot be deleted."
   - Shared confirmation: extract one reusable composition, `apps/web/src/ui/compositions/confirm-dialog.tsx`, from `AgentStatusDialog` (`apps/web/src/features/agents/detail/agent-status-dialog.tsx`). It holds the eyebrow, named title, description, a body slot, the inline error line, Cancel, and a confirm action with a variant. Move `AgentStatusDialog` onto it. The delete dialog and the Archives confirmations use the same composition.
   - The delete dialog's title is "Delete {name}?". Its body is a checkbox list built from the shared `Checkbox` (`apps/web/src/ui/primitives/checkbox.tsx`), one row per kind:
     - "Conversations and messages from its own channel accounts": ticked and disabled. The shared `Tooltip` (`apps/web/src/ui/primitives/tooltip.tsx`) on the row says "Always deleted with the employee". The tooltip must open from the keyboard as well as on hover.
     - "Memory", "Files and saved browser logins" and "Private skills": ticked by default.
   - A short line under the list says unticked data moves to Settings → Archives. Credentials and channel accounts are always deleted and are not shown as options.
   - The destructive confirm button reads "Delete AI employee" ("Deleting…" while the request runs).
   - Cancel and Escape close the dialog, send no request and return focus to the opener. Button labels have no trailing periods.

   Proof: the e2e test under item 5.
2. `DELETE /ui/api/agents/{agentId}` takes `{ keep: Array<'memory' | 'files' | 'skills'> }` (the unticked kinds; empty means delete everything). One Postgres transaction in a new `PostgresAgentDeletionRepository`, next to `PostgresAgentOffboardingRepository` (`apps/core/src/adapters/storage/postgres/repositories/agent-offboarding-repository.postgres.ts`) and shaped like it, deletes what is always deleted. In the same transaction it either deletes each optional kind or hands it to the archive writer from A1. The cascade from the `agents` row alone is not enough. The latest schema snapshot (`apps/core/src/adapters/storage/postgres/schema/migrations/meta/20261213085000_snapshot.json`) shows:
   - **Blocking foreign keys.** These no-action keys make the delete fail, so clear or delete them first. All the columns are nullable.
     - `jobs.lease_run_id` and `job_triggers.run_id`
     - `agent_async_tasks.parent_run_id` and `parent_job_id`
     - `permission_decisions.run_id`
     - `agent_runs.message_id` on other employees' runs that point at messages received through this employee's accounts
   - **History lost through a cascade.** `runtime_events.run_id` cascades from `agent_runs`. Set it to null for this employee's runs before deleting them.
   - **Set-null leaks.** Deleting the agent row only sets these to null, so delete the rows explicitly.
     - `jobs.agent_id` would leave orphan schedules.
     - `skill_catalog.agent_id` would make private skills app-wide. Delete or archive these rows.
     - `outbound_deliveries.agent_id`: delete this employee's undelivered rows. Delivered rows stay as history.
   - **Always deleted.**
     - Channel accounts and their messages, history coverage and group-join onboarding (cascade from `provider_accounts`).
     - Conversation installs, sessions, summaries and digests.
     - Owned Gantry secrets:
       - Owned means a `gantry-secret:` name in this employee's `provider_accounts.runtime_secret_refs_json` (written by reconcile through `normalizeRuntimeSecretRefs` in `apps/core/src/config/settings/desired-state-service.ts`, and by the console create flow in `apps/core/src/control/server/routes/browser-channel-accounts.ts`) or in current settings `providerAccounts` whose `agentId` is the folder.
       - Keep any name that another account (in the database or settings) or `mcp_servers.credential_refs_json` still uses.
       - Delete owned secrets from `capability_secrets` in the transaction. `model_credentials` are app-wide and stay. `env:` and `aws-sm:` refs are only forgotten.
     - Jobs and their triggers, async tasks, `control_http_webhooks`, `pending_access_requests`, `proactive_surfacing_opt_ins`, `pattern_candidates` and `live_admission_work_items` (by `agent_id`).
     - The operational memory tables: `memory_candidates`, `memory_recall_events`, `memory_review_requests`, `memory_dream_runs`, `memory_dream_decisions` and `memory_embedding_backfill_runs`.
     - `permission_decision_memory` and `permission_promotion_counters`, which are keyed by folder.
     - Open `pending_interactions` for the folder are set to `cancelled`. Finished prompts stay as audit.
   - **Optional kinds** (deleted when ticked, archived when unticked):
     - Memory: `memory_items`, `memory_evidence` and `memory_item_embeddings` for this `agent_id`. Rows with a null `agent_id` are shared memory and are never touched.
     - Files and saved browser logins: `file_artifacts` rows (all versions, including soft-deleted ones) and this employee's `browser_profiles` rows.
       - Match browser profiles by exact name, never by prefix. Before the transaction, the B port method reads this employee's conversation routes (`ops.getAllConversationRoutes()` entries whose `folder` is this folder).
       - For each route it computes the name with `resolveConversationBrowserProfile({ agentId: folder, workspaceKey: folder, conversationId: jid, providerAccountId: route.providerAccountId ?? null })` from `apps/core/src/shared/browser-profile-scope.ts`. These are the same inputs as `apps/core/src/runtime/group-browser-status.ts`.
       - The shared default profile `gantry` stays.
     - Private skills: `skill_catalog` rows with this `agent_id`.
   - **Kept as history:** `runtime_events` (run link cleared), `permission_decisions`, finished `permission_prompts`, `identity_offboarding_audit`, `mcp_server_audit_events`, delivered `outbound_deliveries`, `runtime_dependencies`, and app-level MCP servers, tools, skills and secrets.
   - **Service person.** The `users` row whose `agent_id` is this employee is kept and marked `offboarded`, with retired aliases, as in offboarding. Blocking keys from `user_aliases`, `conversation_participants`, `conversation_approvers` and `memory_items` point to it.
   - **Last step.** Delete the `agents` row. Its cascade removes config versions, tool, skill and MCP bindings, tool sources, runs, onboarding setups and verifications, control HTTP sessions and amendment proposals. Then write a runtime event of the new type `identity.deleted` with a null `agent_id`. Its payload holds the agent id, the name, the removed counts and the kept kinds.
   - **Archive storage (new).** There are two tables in `apps/core/src/adapters/storage/postgres/schema/employee-archives.ts`, added by one generated migration (`npm run db:migrations:generate`).
     - `employee_archives`: `id` is `archive:<uuid>`. Columns: `app_id` (FK to apps, cascade), `former_agent_id`, `name`, `deleted_at`, `deleted_by`, `kinds_kept` jsonb.
     - `employee_archive_items`: `id`, `archive_id` (FK to `employee_archives`, cascade), `app_id`, `kind` (`file` | `browser_login` | `skill`), `label`, `storage_ref`, `size_bytes`, `metadata` jsonb and `original_created_at`, with an index on `(archive_id, kind)`.
   - **How each kept kind is archived.**
     - Memory stays in place. Its rows are re-owned by setting `agent_id` to the archive id. Kept items get the new status `archived`. Recall and active-key uniqueness only read `status = 'active'` (`apps/core/src/memory/app-memory-item-queries.ts`), and no live agent id starts with `archive:`.
     - File, browser-profile and skill bytes stay where they are. Their live index rows (`file_artifacts`, `browser_profiles`, `skill_catalog`) cannot stay: the first cascades with the agent, the last would turn app-wide, and a live employee could find browser profiles by name. So the index metadata is copied into `employee_archive_items` and the live rows are deleted. With no live row left, no employee or turn can reach the bytes.
     - For saved logins, record every stored version, not only the latest. B lists the versions under `browser-profiles/<profile>/` before the transaction.
     - Only metadata is copied, never the bytes.
   - **Why the new tables are needed.** Re-owning in place works for memory, which has no foreign key to agents. It does not work for files or skills, whose foreign keys cascade or set null.

   Proofs:
   - `apps/core/test/integration/agent-deletion.postgres.integration.test.ts`, test "deletes ticked data, keeps unticked data in an archive and always deletes credentials, accounts and their messages" (B2).
     - Seed through settings and `SettingsDesiredStateService.reconcile`, as `seedHistoryAccount` in `apps/core/test/harness/signed-in-console.ts` does.
     - Seed two employees. Their folders share a prefix (`sales` and `sales-support`), and their channel accounts share one secret.
     - Give the deleted employee: its own secret, an install (also in a conversation hosted by the second employee's account), a job with a trigger, a finished run with a runtime event and a permission decision, a pending approval, a remembered decision, memory, a file artifact, a saved browser profile, a private skill, a webhook and a pending delivery.
     - Run it twice. With `keep: ['memory']`: memory is re-owned and archived, everything else is gone. With `keep: []`: nothing is archived.
     - Both runs keep the shared secret, the second employee's rows and browser profile, shared memory, the runtime event (run link cleared) and the offboarded service person.
   - `apps/core/test/integration/employee-archive.postgres.integration.test.ts`, test "archived memory is never recalled or listed for a live employee" (A1). Recall for a new employee with the same folder, and the shared memory list, return nothing archived.
3. The settings entry is removed in the same transaction, so the employee cannot come back. Reconcile saves every folder in `settings.agents` as an active agent (`SettingsDesiredStateService.reconcile`).
   - **Settings helper.** Build the next settings with `removeAgentFromRuntimeSettings` (`apps/core/src/config/settings/agent-settings-removal.ts`). Extend it to:
     - drop every `installedAgents` entry whose `agentId` is the folder, in all conversations
     - drop top-level `bindings` for the folder
     - remove the folder from other employees' `delegates`
   - **Repository inputs.** The repository takes `expectedSettingsRevision`, `settingsDocument` and `minReaderVersion`, and appends the revision with `appendSettingsRevisionWithExecutor`, as offboarding does.
   - **Port method.** Routes cannot import `config/`. So B adds `deleteAgent({ runtimeHome, appId, agentId, keep, actor })` and `removeStoredData(refs)` to `ControlAgentSettingsPort` (`apps/core/src/application/control-plane/control-plane-storage-model.ts`). Implement them in `createControlAgentSettingsPort` (`apps/core/src/app/bootstrap/fleet-boot.ts`). Add throwing stubs to the unavailable port in `apps/core/src/control/server/index.ts`.
   - **What `deleteAgent` does.**
     - Before the transaction: it loads the settings, removes the employee, serializes the revision document, reads the latest revision and `currentSettingsReaderVersion()`, computes the browser profile names and lists their stored versions.
     - It then calls the A2 use case.
     - After the commit: it writes `settings.yaml` (as `runOffboard` does in `apps/core/src/cli/group-offboard.ts`) and removes the bytes of ticked kinds through `removeStoredData`:
       - the file-artifact bytes this deletion owns: delete each indexed file of the deleted generation one by one under `app_<app>/agent_<id>` in the `LocalFileArtifactBytes` root (`apps/core/src/adapters/artifacts/files/local-file-artifact-bytes.ts`), never the whole folder, because a re-created employee with the same folder id shares it with files kept in an earlier archive. Remove the folder only when it is then empty. Test: keep files in archive A, re-create the employee in the same folder, delete it with Files ticked, and assert archive A's files still exist.
       - each saved login's whole `browser-profiles/<profile>/` folder or S3 prefix (`browserProfileStorageRefFor` in `apps/core/src/adapters/artifacts/browser-profiles/browser-profile-bundle.ts`)
       - each private skill's `apps/<app>/skills/<skillId>/` package (`apps/core/src/adapters/artifacts/skills/local-skill-artifact-store.ts`)
   - **New store methods.** Add `listBrowserProfileVersions` and `deleteBrowserProfile` to `BrowserProfileArtifactStore`, and `deleteSkillArtifacts` to `SkillArtifactStore`, each with local and S3 implementations.
   - **Cleanup failures.** Cleanup is idempotent (a missing folder or object counts as removed). Each step runs even if an earlier one failed, and each failure adds a plain item to `cleanupFailed`. A failed `settings.yaml` write is reported the same way; startup restores the file from the committed revision. The route then calls `ctx.syncSettingsFromProjection(appId)`.
   - **Refusals.** These checks run inside the transaction before any write, so a refusal changes nothing:
     - the default employee: the storage readiness check needs `agent:main_agent` (`apps/core/src/adapters/storage/postgres/storage-service.ts`), and the internal app channel is bound to `main_agent` (`apps/core/src/channels/provider-account-channel-connect.ts`)
     - a `leased` `agent_runs` row (work in progress)
     - a conversation that other employees still use and that only this employee's account owns (`removeAgentFromRuntimeSettings` throws there)
     - a changed settings revision

   Proofs:
   - In the item 2 file (A2): "a settings reload after deletion does not bring the employee back". Decode the appended revision and run reconcile and `exportCurrentDesiredState` on it. Check that:
     - the agent row stays absent
     - the folder is missing from `agents`, `providerAccounts` and `bindings`
     - the second employee's delegates no longer list it
   - `apps/core/test/integration/agent-deletion-route.postgres.integration.test.ts` (B) calls `handleBrowserAgentRoutes` as `console-agent-reads.postgres.integration.test.ts` does. Test "deleting through the console removes ticked files and saved logins from disk and keeps unticked ones". It seeds two stored versions of one saved login. With `keep: ['files']` the bytes stay and the archive items list both versions; with `keep: []` the bytes are gone.
4. Settings → Archives lists deleted employees that have kept data, newest first. Each row shows the name, deletion date, kept kinds and counts (memory items; files and saved logins with total size; private skills).
   - **Detail view.** Opening one shows each kept kind's entries: memory kind, key and a short value; file virtual path, version and size; saved login profile label and version count; skill name and size. There is no restore.
   - **Permanent deletion.** "Delete" on a kind, or "Delete everything" for the archive, opens the shared confirmation ("Permanently delete {kind} kept from {name}?") with a destructive button.
   - **Endpoints.** New file `apps/core/src/control/server/routes/browser-archives.ts`, registered in `apps/core/src/control/server/browser-route-dispatch.ts`, with the same session, origin, `agents:admin` and hosted reauthentication checks as `browser-agents.ts`:
     - `GET /ui/api/archives` and `GET /ui/api/archives/{archiveId}`
     - `DELETE /ui/api/archives/{archiveId}/kinds/{kind}` and `DELETE /ui/api/archives/{archiveId}`
   - **What a delete removes.** The A1 repository deletes:
     - memory: rows whose `agent_id` is the archive id, in `memory_items`, `memory_evidence` and `memory_item_embeddings`
     - other kinds: the item rows
   - **Archive record.** When the last kept kind is deleted, the archive record goes too.
   - **Byte cleanup.** After the commit the route passes each removed item's exact `storage_ref` to `ctx.agentSettings.removeStoredData`. Archive deletion removes only those recorded refs, never a whole profile or agent folder. That folder may now hold a re-created employee's data.
   - Add all four paths to `apps/core/src/control/server/openapi.ts`.

   Proofs:
   - `apps/core/test/integration/employee-archive.postgres.integration.test.ts` (A1): "deleting one kept kind or the whole archive removes its records and returns the exact stored refs".
   - `apps/core/test/integration/browser-archives-route.postgres.integration.test.ts` (C): "Archives lists and shows kept data and permanently deletes one kind or all". It also checks that a re-created employee's files in the same folder survive.
5. **Delete responses** (`apps/core/src/control/server/routes/browser-agents.ts`):
   - 404: an unknown employee, or one in another app.
   - 409 `CONFLICT`, with a plain sentence for each refusal in item 3:
     - "The default AI employee cannot be deleted."
     - "{name} is working. Disable it and try again when its work stops."
     - "{name} owns the channel connection for a conversation other employees still use. Remove them from that conversation first."
     - "Settings changed while deleting. Try again."
   - 200 `{ deleted: { id, name, counts, archiveId | null }, cleanupFailed: string[] }` once the deletion is committed.
   - Any other error before the commit uses the existing error response, and nothing has changed. The handler's catch-all returns 400, so map refusals before it.

   **Web, on success:** the app invalidates the agent and navigation queries, opens the Roster and shows `toast.success('{name} was deleted')`. When kinds were kept, the toast adds "Kept data is in Settings → Archives". When `cleanupFailed` is not empty, it shows `toast.warning` naming the items instead.

   **Web, on refusal or failure:** the dialog stays open and shows the server's sentence in its error line. Archive deletes follow the same rules, with 404 for an unknown archive or kind.

   Proofs:
   - In the B route test: "refused deletions explain why and change nothing" and "a cleanup failure after the commit is reported and the employee stays deleted". The second gives the port a browser profile store that throws.
   - One e2e: `apps/core/test/e2e/console-employee-delete.postgres.e2e.test.ts`, test "items 1 to 5 delete an employee keeping its memory, then view and delete the kept memory in Archives". W1 creates it with the delete part, and W2 extends the same test.
     - Setup:
       - Reuse `withSignedInConsole` and the seeding pattern from `apps/core/test/harness/signed-in-console.ts`, plus the Roster checks from `console-roster.postgres.e2e.test.ts`.
       - Seed an employee with a Slack account whose token is a Gantry secret, memory and a profile file, plus a second employee.
       - `startTestControlServer` passes no `agentSettings` port, and the fallback in `apps/core/src/control/server/index.ts` throws. So add an optional `agentSettings` input to `apps/core/test/harness/control-http-server.ts`, and have `withSignedInConsole` pass the real `createControlAgentSettingsPort()`.
       - `withSignedInConsole` also passes a real runtime app with `loadState`, as `console-mcp-attachments.postgres.e2e.test.ts` does with `getDefaultRuntimeApp()`.
     - W1 part:
       - Open Settings, then the dialog. Check the locked row and its tooltip. Cancel, and check the employee is still listed.
       - Reopen, untick Memory, confirm, wait for the toast and the Roster, and check the row is gone. Reload, and check it is still gone.
       - The default employee's button is disabled with its reason.
       - The dialog shows the refusal sentence for an employee with a leased run.
     - W2 part:
       - Open Settings → Archives from the navigation. The deleted employee is listed with Memory and its count.
       - Open it, delete the memory kind through the confirmation, and check the archive disappears.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| A1 | Archive records for kept data | The two archive tables and their migration. A repository that writes an archive inside a deletion transaction (re-owns memory, copies file, saved-login and skill index rows), reads archives with counts and entries, and deletes one kind or a whole archive, returning the exact stored refs. | 2, 4 | `apps/core/src/adapters/storage/postgres/schema/employee-archives.ts`, `apps/core/src/adapters/storage/postgres/schema/index.ts`, `apps/core/src/adapters/storage/postgres/schema/migrations/`, `apps/core/src/adapters/storage/postgres/repositories/employee-archive-repository.postgres.ts`, `apps/core/test/integration/employee-archive.postgres.integration.test.ts` | Add "archived memory is never recalled or listed for a live employee" (2) and "deleting one kept kind or the whole archive removes its records and returns the exact stored refs" (4). | - | No | |
| A2 | Delete an employee's data with choices | One transaction deletes what is always deleted and, for each optional kind, deletes it or archives it through A1. It removes the settings entry and refuses the default employee, work in progress, a sole-owner shared conversation and a changed revision. | 2, 3, 5 | `apps/core/src/adapters/storage/postgres/repositories/agent-deletion-repository.postgres.ts`, `apps/core/src/application/agents/delete-agent.ts`, `apps/core/src/config/settings/agent-settings-removal.ts`, `apps/core/src/domain/events/runtime-event-types.ts`, `apps/core/test/integration/agent-deletion.postgres.integration.test.ts` | Add "deletes ticked data, keeps unticked data in an archive and always deletes credentials, accounts and their messages" (2), "a settings reload after deletion does not bring the employee back" (3) and "refuses the default employee and an employee with work in progress and changes nothing" (5). | A1 | No | |
| B | Delete an employee through the console API | `DELETE /ui/api/agents/{agentId}` with the kept kinds. It writes `settings.yaml`, removes bytes of ticked kinds, reports cleanup failures, reloads routes and returns plain refusals. Employee views say which one is the default. It also adds the store methods for listing and deleting saved logins and skill packages. | 2, 3, 5 | `apps/core/src/control/server/routes/browser-agents.ts`, `apps/core/src/control/server/routes/browser-agents-helpers.ts`, `apps/core/src/application/control-plane/control-plane-storage-model.ts`, `apps/core/src/app/bootstrap/fleet-boot.ts`, `apps/core/src/control/server/index.ts`, `apps/core/src/adapters/artifacts/files/local-file-artifact-bytes.ts`, `apps/core/src/domain/ports/browser-profile-artifact-store.ts`, `apps/core/src/adapters/artifacts/browser-profiles/local-browser-profile-artifact-store.ts`, `apps/core/src/adapters/artifacts/browser-profiles/s3-browser-profile-artifact-store.ts`, `apps/core/src/domain/ports/skill-artifact-store.ts`, `apps/core/src/adapters/artifacts/skills/local-skill-artifact-store.ts`, `apps/core/src/adapters/artifacts/skills/s3-skill-artifact-store.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/test/integration/agent-deletion-route.postgres.integration.test.ts`, `apps/core/test/unit/control/openapi.test.ts` | Add "deleting through the console removes ticked files and saved logins from disk and keeps unticked ones" (2, 3), "refused deletions explain why and change nothing" (5) and "a cleanup failure after the commit is reported and the employee stays deleted" (5). Extend the OpenAPI path test. | A2 | No | |
| C | Archives API | Endpoints to list archives, show one, and permanently delete one kind or all, removing exactly the recorded stored bytes after the commit. | 4 | `apps/core/src/control/server/routes/browser-archives.ts`, `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/test/integration/browser-archives-route.postgres.integration.test.ts`, `apps/core/test/unit/control/openapi.test.ts` | Add "Archives lists and shows kept data and permanently deletes one kind or all" (4). Extend the OpenAPI path test. | B | No | |
| W1 | Choose what to delete from the employee page | A Delete section on the Settings tab. A named confirmation with the checkbox list and the locked conversations row with its tooltip, on a shared confirmation composition (the availability dialog moves onto it). Success, warning and refusal messages. | 1, 3, 5 | `apps/web/src/ui/compositions/confirm-dialog.tsx`, `apps/web/src/features/agents/detail/agent-status-dialog.tsx`, `apps/web/src/features/agents/detail/agent-delete-dialog.tsx`, `apps/web/src/features/agents/components/agent-settings.tsx`, `apps/web/src/features/agents/detail/tabs/agent-settings-tab.tsx`, `apps/web/src/features/agents/routes/agent-detail-route.tsx`, `apps/web/src/features/agents/agents-queries.ts`, `apps/core/test/e2e/console-employee-delete.postgres.e2e.test.ts`, `apps/core/test/harness/control-http-server.ts`, `apps/core/test/harness/signed-in-console.ts` | Create "items 1 to 5 delete an employee keeping its memory, then view and delete the kept memory in Archives" with the delete part (1, 3, 5). The existing employee-tabs e2e keeps passing with the availability dialog on the shared composition. | B | Yes | |
| W2 | Settings → Archives page | An Archives item next to Authentication & Access. A page built on `PageHeader` and `DataTable` listing deleted employees with kept kinds and counts, a detail view of the kept entries, and permanent deletion of a kind or everything through the shared confirmation. | 2, 4 | `apps/web/src/features/archives/`, `apps/web/src/app/app-navigation.tsx`, `apps/web/src/app/routes/administration-routes.ts`, `apps/core/test/e2e/console-employee-delete.postgres.e2e.test.ts` | Extend the same e2e test with the Archives part: listed with Memory and its count, then the kept memory deleted (2, 4). | C, W1 | Yes | |

New moving parts: archive records for kept data - two new tables, `employee_archives` and `employee_archive_items`, added by one migration (Done-when 2 and 4)

## Notes

- Ruling: Offboarded employees can be deleted - deletion is how an owner clears what offboarding keeps.
- Ruling: The default employee cannot be deleted - the storage readiness check requires `agent:main_agent`, and the internal app channel is bound to it, so deleting it would stop the runtime from starting.
- Ruling: Kept memory stays in place, re-owned by the archive id with status `archived`. Kept files, saved logins and skills keep their bytes in place, and only their index metadata moves to archive items - memory has no foreign key to agents, but `file_artifacts` cascades with the agent and `skill_catalog` would turn app-wide. Removing the live index rows is what makes the bytes unreachable.
- Ruling: Archive deletion removes only the exact stored refs it recorded - a re-created employee with the same folder may write to the same profile or agent folder, and its data must survive.
- Ruling: Operational memory records (candidates, recall events, review requests, dream and backfill runs) are always deleted, even when Memory is kept - they are processing state, not memory.
- Ruling: An archive record is created whenever a kind is unticked, even if that kind is empty - the person sees what they chose. The record goes when its last kind is deleted.
- Ruling: Activity and audit history always stay - history is a record, not a capability. Run links are cleared first because `runtime_events.run_id` cascades.
- Ruling: The employee's service person record stays, offboarded with retired aliases - past conversations and approvers point to it with blocking keys, and it holds no credentials.
- Ruling: Only Gantry-stored secrets that no other channel account or MCP server references are deleted - shared credentials must stay. `env:` and `aws-sm:` values live outside Gantry, and model keys are app-wide.
- Ruling: App-level MCP servers, tools, skills and tool secrets stay, and only the employee's bindings go - those belong to the Tools and Skills screens.
- Ruling: Open approval requests are cancelled, and remembered approval choices are deleted - cancelled requests cannot be answered, and finished prompts stay as audit.
- Ruling: Deleting is refused while a run is in progress - removing rows under a live lease makes that run fail mid-write. Runs that have not started are removed.
- Ruling: Other employees' delegate lists drop the deleted employee - blocking deletion would contradict the request.
- Ruling: Deletion is refused when the employee's channel account is the only owner of a conversation that other employees still use - choosing a new owner account is out of scope.
- Ruling: An open Slack or Telegram connection stays open until the next restart - channels connect at startup and disconnect only at shutdown (`apps/core/src/app/bootstrap/channel-wiring.ts`). Its routes, account rows and employee are gone, so nothing answers through it.
- Ruling: Cleanup after the commit is reported, not retried - a retry would need a background job. Each step is idempotent and the response names leftovers.
- Ruling: Saved logins are found by exact profile names computed from the employee's current conversation routes - a name prefix would match another employee whose folder shares it.
- Ruling: The person does not type the name to confirm - the title and button name the employee, as the availability dialog already does.
- Ruling: Archives is registered in `administration-routes.ts` at path `settings/archives`, and its navigation item sits in the account group after Authentication & Access - the brief asks for it next to that item.
- W1 and W2 follow the Roster, Tools and Onboarding design language. They reuse one confirmation composition, the shared `Checkbox`, `Tooltip`, `PageHeader` and `DataTable` instead of copying per screen, and run unslop and simplify on the changed screens. Their pull requests include light and dark screenshots of the delete dialog and the Archives page.
- The generated migration (SQL, snapshot and journal) belongs to A1 only. No other part regenerates it.
- No started part of another story reserves these paths. Estimated hand-written changes outside tests, excluding the generated migration: A1 about 330 lines, A2 about 390, B about 380, C about 220, W1 about 360, W2 about 330.
