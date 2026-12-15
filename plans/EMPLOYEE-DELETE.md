# Delete an AI employee, with an Archives section

7 parts · Risks: permanent deletion of the data you choose · New moving parts: archive records for kept data, and an owner on each saved login

## What changes for you

- Each AI employee's Settings tab gets a Delete button. Offboarded employees can be deleted too. The default employee cannot be deleted, and its Settings tab says why.
- The delete confirmation names the employee and lets you choose what to delete. Two kinds of data have a checkbox, both ticked by default:
  - Conversations and messages
  - Memory
- What you untick is not deleted. It moves to a new **Archives** section in Settings, under the employee's name and the date it was deleted.
- These are always removed: its credentials and channel accounts (the tokens Gantry saved for them), its files, all its saved browser logins (including copies on workers' disks and logins from conversations it left earlier), its private skills, its settings entry, schedules, webhooks, conversation links, open approval requests and remembered approval choices.
- Activity and audit history always stay. So do credentials, tools, model keys and MCP servers that other employees use.
- In Archives you can see what was kept for each deleted employee, and permanently delete any part of it, or all of it. Archived data cannot be restored.
- Gantry does not change tokens stored outside it (environment variables or AWS Secrets Manager) or the bot apps in Slack or Telegram. To make a token unusable, revoke it on that platform.
- Its open Slack or Telegram connection is closed at once, so its token is no longer held anywhere in Gantry.
- An employee cannot be deleted while it is doing work. The console says to disable it first and try again when it is idle.

Design: none (no new layout: the delete confirmation reuses the existing availability confirmation with the shared checkbox list, and Archives reuses the Settings page layout and the shared table and confirmation used on Roster and Tools)

## Why

Offboarding stops an AI employee but keeps its secrets and stored data. The console cannot remove an employee completely, or let a person keep some of its data on purpose.

## Done when

1. **A person can delete any AI employee except the default one from its Settings tab, choosing what to delete in a confirmation that names the employee. Cancel changes nothing.**
2. **Ticked data is deleted. Unticked data is kept and listed in Settings → Archives under that employee. Everything else it owned, including credentials, channel accounts, files, saved browser logins and private skills, is always deleted, and its open connections close at once.**
3. **After deletion the employee is gone from the Roster, gets no new messages or scheduled work, and does not come back after a settings reload or restart.**
4. **In Archives a person can view what was kept for each deleted employee and permanently delete any part of it or all of it.**
5. **The console confirms a successful deletion. If deletion is refused or fails before it is saved, the console says why and nothing changes. If leftover files can't be removed, the console says so and names them.**

## Risks

- Deleting permanently removes the employee's credentials and the data you tick, and deleting from Archives is permanent too. Neither can be undone.

Decided: Archives lets you view and permanently delete kept data; no restore (owner choice).
Decided: credentials and channel accounts are always deleted, never archived (owner choice).
Decided: only conversations and messages, and memory, are optional; files, saved browser logins and private skills are always deleted (owner choice).
Decided: open Slack or Telegram connections close at once, and saved logins on workers' disks and from earlier conversations are deleted too (owner choice).

## For the builders

### Done-when details

1. **Settings tab section.** The Settings tab's Availability panel (`apps/web/src/features/agents/components/agent-settings.tsx`) gets a separate "Delete AI employee" section. It shows for active, paused and offboarded employees.
   - **Default employee.** `agentView` (`apps/core/src/control/server/routes/browser-agents-helpers.ts`) returns `isDefault: true` for `agent:main_agent`, the `DEFAULT_AGENT_ID` in `apps/core/src/adapters/storage/postgres/seeds.ts`. For that employee the section shows a disabled button and "The default AI employee cannot be deleted."
   - **Shared confirmation.** Extract one reusable composition, `apps/web/src/ui/compositions/confirm-dialog.tsx`, from `AgentStatusDialog` (`apps/web/src/features/agents/detail/agent-status-dialog.tsx`). It has an eyebrow, a named title, a description, a body slot, an inline error line, Cancel, and a confirm action with a variant. Move `AgentStatusDialog` onto it. The delete dialog and the Archives confirmations use it too.
   - **Delete dialog.**
     - The title is "Delete {name}?".
     - The body is a checkbox list built from the shared `Checkbox` (`apps/web/src/ui/primitives/checkbox.tsx`) with two rows, both ticked by default: "Conversations and messages" and "Memory".
     - One line under the list says unticked data moves to Settings → Archives.
     - A second line lists what is always deleted, in the owner's words.
     - The destructive confirm button reads "Delete AI employee", and "Deleting…" while the request runs.
     - Cancel and Escape close the dialog, send no request and return focus to the opener.
     - Button labels have no trailing periods.

   Proof: the e2e test under item 5.

2. **Request and transaction.** `DELETE /ui/api/agents/{agentId}` takes `{ keep: Array<'conversations' | 'memory'> }`, the unticked kinds; an empty array deletes both.
   - One Postgres transaction in a new `PostgresAgentDeletionRepository` deletes everything that is always deleted. For each optional kind it either deletes the data or hands it to the A1 archive writer.
   - Shape the repository like `PostgresAgentOffboardingRepository` (`apps/core/src/adapters/storage/postgres/repositories/agent-offboarding-repository.postgres.ts`) and place it next to that file.
   - The cascade from the `agents` row alone is not enough. The latest schema snapshot (`apps/core/src/adapters/storage/postgres/schema/migrations/meta/20261213085000_snapshot.json`) shows the problems listed under the next four bullets.
   - **Blocking foreign keys.** Clear or delete these first. All of these columns are nullable.
     - `jobs.lease_run_id`
     - `job_triggers.run_id`
     - `agent_async_tasks.parent_run_id` and `parent_job_id`
     - `permission_decisions.run_id`
     - `agent_runs.message_id` on other employees' runs that point at messages received through this employee's accounts
   - **History.** `runtime_events.run_id` cascades from `agent_runs`. Set it to null for this employee's runs first.
   - **Set-null leaks.**
     - Delete `jobs` rows with this `agent_id`. Otherwise orphan schedules survive.
     - Delete `skill_catalog` rows with this `agent_id`. Otherwise private skills become app-wide.
     - Delete this employee's undelivered `outbound_deliveries`.
   - **Always deleted.**
     - Channel accounts, and through their cascade any messages not archived, plus history coverage and group-join onboarding.
     - Conversation installs, sessions, summaries and digests (runtime state, not the "Conversations and messages" kind).
     - Owned Gantry secrets:
       - A secret is owned when its `gantry-secret:` name appears in this employee's `provider_accounts.runtime_secret_refs_json`, or in current settings `providerAccounts` whose `agentId` is the folder.
       - Keep any name that another account (in the database or in settings) or `mcp_servers.credential_refs_json` still uses.
       - Delete owned secrets from `capability_secrets` inside the transaction.
       - `model_credentials` are app-wide and stay. `env:` and `aws-sm:` refs are only forgotten.
     - Jobs and their triggers, async tasks, `control_http_webhooks`, `pending_access_requests`, `proactive_surfacing_opt_ins`, `pattern_candidates` and `live_admission_work_items`, all by `agent_id`.
     - Operational memory records: `memory_candidates`, `memory_recall_events`, `memory_review_requests`, `memory_dream_runs`, `memory_dream_decisions` and `memory_embedding_backfill_runs`.
     - `permission_decision_memory` and `permission_promotion_counters`, which are keyed by folder.
     - Open `pending_interactions` for the folder are set to `cancelled`.
     - `file_artifacts` rows: return each row's exact `storage_ref` for removal after the commit.
     - Private skills: return their skill ids for package removal.
     - Saved browser logins: see the saved browser logins bullet below.
   - **Kept as history.**
     - `runtime_events`, with the run link cleared
     - `permission_decisions` and finished `permission_prompts`
     - `identity_offboarding_audit` and `mcp_server_audit_events`
     - delivered `outbound_deliveries` and `runtime_dependencies`
     - app-level MCP servers, tools, skills and secrets
   - **Service person.** The `users` row whose `agent_id` is this employee is kept, marked `offboarded`, with retired aliases.
   - **Last step.** Delete the `agents` row. Its cascade removes config versions, bindings, tool sources, runs, onboarding records, control HTTP sessions and amendment proposals.
   - **Deletion event.** Write a runtime event of the new type `identity.deleted` with a null `agent_id`. Its payload carries:
     - the agent id, folder and name
     - the counts and the kept kinds
     - `browserProfiles`: the exact profile names deleted
     - `deletedAt`
   - **Optional kind: Memory.** The rows stay in place and the archive takes ownership:
     - set `agent_id` to the archive id in `memory_items`, `memory_evidence` and `memory_item_embeddings`
     - give the items the new status `archived`

     Recall and the active-key uniqueness rule read only `status = 'active'` (`apps/core/src/memory/app-memory-item-queries.ts`). No live agent id starts with `archive:`. Rows with a null `agent_id` are shared memory and are never touched. When ticked, delete those rows.
   - **Optional kind: Conversations and messages.**
     - Covered: messages sent or received through this employee's own channel accounts, with their `message_parts` and `message_attachments`.
     - Why they are copied: `messages.provider_account_id` cascades with the accounts, which are always deleted. Leaving the rows in place would also let other employees in the same conversation read them through conversation history.
     - When kept, copy each message into `employee_archive_messages` before the accounts are deleted. Copy the conversation id and label, thread, direction, sender name, time, text from the parts, and attachment name, type and exact `storage_ref`. Attachment bytes stay where they are.
     - When ticked, return the attachment `storage_ref`s so the bytes are removed after the commit.
   - **Archive storage (new).** Add `apps/core/src/adapters/storage/postgres/schema/employee-archives.ts` and one generated migration (`npm run db:migrations:generate`). The tables:
     - `employee_archives`: `id` (`archive:<uuid>`), `app_id` (FK to apps, cascade), `former_agent_id`, `name`, `deleted_at`, `deleted_by`, `kinds_kept` (jsonb).
     - `employee_archive_messages`: `id`, `archive_id` (FK, cascade), `app_id`, `conversation_id`, `conversation_label`, `thread_id`, `direction`, `sender_display_name`, `sent_at`, `text`, `attachments` (jsonb), `original_message_id`. Index on `(archive_id, conversation_id, sent_at)`.

     An archive record is created whenever a kind is kept.
   - **Saved browser logins (always deleted, all of them).** A profile name is `c-<compactSegment(folder)>-<12 hex>`, with the prefix cut to 48 characters (`resolveConversationBrowserProfile` in `apps/core/src/shared/browser-profile-scope.ts`). Folders allow up to 64 characters and mixed case (`apps/core/src/config/settings/runtime-settings-agents-parser.ts`). A profile belongs to the deleted employee when any of these holds:
     - (a) Recorded owner: its recorded `agent_folder` equals the folder. D adds that column to `browser_profiles` and the same field to local profile metadata, written at every snapshot from now on.
     - (b) History: its name equals a name recomputed with `resolveConversationBrowserProfile({ agentId: folder, workspaceKey: folder, conversationId, providerAccountId })`. The inputs are each conversation in the employee's recorded history (current routes, conversation installs, `agent_sessions`, `jobs`, and messages of its accounts), each mapped to the chat JID that routes use, crossed with each of its account ids and with `null`.
     - (c) Name: it has no recorded owner, and the segment between `c-` and the final `-<12 hex>` equals `compactSegment(folder)`, but only when that segment was not cut (folder compacts to 46 characters or fewer) and no other current employee's folder compacts to the same segment.

     The shared default profile `gantry` is never matched. The matching rule is one pure function in D's `apps/core/src/runtime/browser-profile-ownership.ts`, used by B at delete time and by D's worker sweep.

     At delete time, B removes the matched profiles from three places:
     - the matched `browser_profiles` rows, inside the transaction
     - every stored version under `browser-profiles/<profile>/` in the local or S3 store (`browserProfileStorageRefFor` in `apps/core/src/adapters/artifacts/browser-profiles/browser-profile-bundle.ts`)
     - the matched local profile folders under `getBrowserProfilesRoot()` (`apps/core/src/runtime/browser-profiles.ts`) on the deleting machine

     Copies on other workers are removed by D's sweep, described under item 2's connection rules below.
   - **What cannot be traced.** Three conditions together make a saved login untraceable:
     - it was saved before this change, so it has no recorded owner
     - its conversation is in none of the recorded history listed in (b)
     - the employee's folder is longer than 46 characters, or differs only by letter case from another current employee's folder

     Such a login stays. Console-created employees use 36-character lowercase ids and never meet the last condition. A worker that is offline keeps its copy until it next starts.
   - **Open connections close.** D adds `disconnectProviderAccounts(ids)` to `apps/core/src/app/bootstrap/channel-wiring.ts`. For each `connectedChannels` entry whose `providerAccountId` is in `ids`, it:
     - calls `channel.disconnect()`
     - removes the entry and releases that account's inbound lease. This requires keying `connectedChannelLeases` by account.
     - clears its durable-inbound tracking
     - re-binds inbound, through the existing connect path, for any other live account that shared the deleted adapter's inbound connection

     It runs in every process from a new `onSettingsApplied(previous, next)` callback that receives the provider-account ids present before and missing after. Wire that callback into two places:
     - the local file watcher (`apps/core/src/runtime/settings-reload-watcher.ts`, wired in `apps/core/src/app/index.ts`)
     - the fleet `SettingsRevisionListener` (`apps/core/src/runtime/settings-revision-listener.ts`, wired in `apps/core/src/app/bootstrap/fleet-boot.ts`)

     The same callback runs the worker sweep (next bullet). After the commit, B publishes the settings-revision wakeup (`PostgresSettingsRevisionNotifier` in `apps/core/src/config/settings/settings-revision-notify.ts`), so fleet processes act as soon as the notification arrives. In local mode the file watcher acts within its poll interval, which is 5 seconds by default. Dropping the adapter releases the token held in memory.
   - **Worker sweep.**
     - On each `onSettingsApplied` that removes an agent folder, and once at startup, a worker reads the `identity.deleted` events.
     - It removes each local profile folder that matches the deleted folder, by an exact name from the event or by the ownership rule.
     - It removes a folder only when the folder's local `created_at` is earlier than the event's `deletedAt`, so a re-created employee's new copy survives.
     - It skips profiles that are locked by a running browser.

   **Proofs.**
   - `apps/core/test/integration/agent-deletion.postgres.integration.test.ts`, test "deletes everything the employee owned except the kinds it keeps, and keeps shared credentials and history" (A2).
     - Seed through settings and `SettingsDesiredStateService.reconcile`, as `seedHistoryAccount` in `apps/core/test/harness/signed-in-console.ts` does.
     - Seed two employees. Their folders share a prefix (`sales` and `sales-support`), and their accounts share one secret.
     - Give the deleted employee its own secret and a shared-conversation install. Also give it a job with a trigger and a finished run, with an event and a permission decision.
     - Also give it a pending approval, a remembered decision, memory, messages with an attachment, a file artifact, a private skill, saved browser profiles (one per tracing rule), a webhook and a pending delivery.
     - Run once with `keep: ['memory']` and once with `keep: ['conversations']`.
     - Check that the kept kind is archived and unreachable, and that everything else is gone.
     - Check that the second employee's rows, browser profile and secret survive, along with shared memory, history and the service person.
   - `apps/core/test/integration/employee-archive.postgres.integration.test.ts`, test "archived memory and messages are never reachable by a live employee" (A1): recall for a re-created employee with the same folder returns nothing archived, and the shared memory list and conversation history do the same.
   - `apps/core/test/unit/runtime/browser-profile-ownership.test.ts`, test "matches a deleted employee's saved logins by recorded owner, history or unambiguous name only" (D). It covers the prefix-sharing, case-collision, cut-prefix and default-profile cases.
   - `apps/core/test/unit/app/channel-wiring-account-disconnect.test.ts` (D), test "a deleted employee's open channel closes on the next settings change and its account can no longer send".
     - Connect two accounts on the fake adapter from `apps/core/test/harness/fake-channel.ts`. Only the platform is faked.
     - Apply settings without one account through the watcher callback.
     - Check that only that adapter's `disconnect` ran, that it cannot send, and that the other account still sends.
   - `apps/core/test/integration/browser-profile-sweep.postgres.integration.test.ts`, test "a worker removes its copies of a deleted employee's saved logins at the next settings change and at start, and keeps other and re-created employees' copies" (D).

3. **Settings removal.** The settings entry is removed in the same transaction, so a reload cannot bring the employee back. Reconcile saves every folder in `settings.agents` as an active agent (`SettingsDesiredStateService.reconcile`).
   - **Settings helper.** Build the next settings with `removeAgentFromRuntimeSettings` (`apps/core/src/config/settings/agent-settings-removal.ts`). Extend it to:
     - drop every `installedAgents` entry whose `agentId` is the folder, in all conversations
     - drop top-level `bindings` for the folder
     - remove the folder from other employees' `delegates`
   - **Repository inputs.** The repository takes `expectedSettingsRevision`, `settingsDocument` and `minReaderVersion`. It appends the revision with `appendSettingsRevisionWithExecutor`.
   - **Port methods.** Routes cannot import `config/`. So B adds `deleteAgent({ runtimeHome, appId, agentId, keep, actor })` and `removeStoredData(refs)` to `ControlAgentSettingsPort` (`apps/core/src/application/control-plane/control-plane-storage-model.ts`). Implement them in `createControlAgentSettingsPort` (`apps/core/src/app/bootstrap/fleet-boot.ts`). Add throwing stubs in `apps/core/src/control/server/index.ts`.
   - **What `deleteAgent` does.**
     - Before the transaction: it loads the settings, removes the employee, serializes the revision document, reads the latest revision and `currentSettingsReaderVersion()`, and traces the browser profiles.
     - It calls the A2 use case.
     - After the commit:
       - writes `settings.yaml`
       - publishes the wakeup
       - removes stored bytes through `removeStoredData`:
         - each returned `file_artifacts` ref, never the whole `app_<app>/agent_<id>` folder, so a re-created employee's files survive (`apps/core/src/adapters/artifacts/files/local-file-artifact-bytes.ts`)
         - every version of each traced browser profile, plus its local folder
         - each private skill's `apps/<app>/skills/<skillId>/` package (`apps/core/src/adapters/artifacts/skills/local-skill-artifact-store.ts`)
         - ticked attachment bytes, through the provider attachment reclaimer (`createProviderAttachmentReclaimer`, `apps/core/src/app/bootstrap/startup.ts`); and workspace-relative `attachments/...` refs from live Slack downloads (`apps/core/src/channels/slack/inbound-attachment-download.ts`), which that reclaimer rejects: resolve them against the owning conversation's workspace folder (store that folder on each archived message so it survives the employee) and unlink the file. The same two paths run when an archived conversation is permanently deleted from Archives. Test: a Postgres integration test seeds a real `attachments/...` file for a Slack message, deletes it (both on delete and from Archives), and asserts the file is gone.
   - **New store methods.** B adds:
     - `deleteBrowserProfile(profileName)` on `BrowserProfileArtifactStore`, with local and S3 implementations
     - `deleteSkillArtifacts(appId, skillId)` on `SkillArtifactStore`, with local and S3 implementations
     - `removeBytes` use for file refs
   - **Cleanup rules.** Cleanup is idempotent: a missing object counts as removed. Each step runs even if an earlier one failed. Each failure adds a plain item to `cleanupFailed`. A failed `settings.yaml` write is reported too; startup restores the file from the committed revision. The route then calls `ctx.syncSettingsFromProjection(appId)`.
   - **Refusals.** These run inside the transaction before any write, so a refusal changes nothing:
     - the default employee: the storage readiness check needs `agent:main_agent` (`apps/core/src/adapters/storage/postgres/storage-service.ts`), and the internal app channel is bound to `main_agent` (`apps/core/src/channels/provider-account-channel-connect.ts`)
     - a `leased` `agent_runs` row
     - a conversation that other employees use and that only this employee's account owns
     - a changed settings revision

   **Proofs.**
   - In the item 2 file (A2): "a settings reload after deletion does not bring the employee back". Decode the revision and run reconcile and `exportCurrentDesiredState`. Check that the agent row stays absent, the folder is gone from `agents`, `providerAccounts` and `bindings`, and the other employee's delegates no longer list it.
   - `apps/core/test/integration/agent-deletion-route.postgres.integration.test.ts` (B) calls `handleBrowserAgentRoutes` as `console-agent-reads.postgres.integration.test.ts` does. Test "deleting through the console removes the employee's files, saved logins and skill packages from storage and keeps a re-created employee's files":
     - seed two stored versions of one login
     - seed a file written under the same folder by a later employee with the same id

4. **Archives page.** Settings → Archives lists deleted employees with kept data, newest first. Each row shows the name, deletion date and kept kinds with counts: conversations and messages, and memory items.
   - **Opening an archive** shows:
     - the conversations, each with its message count; opening one shows its messages (sender, time, text and attachment names)
     - the memory items (kind, key and a short value)

     There is no restore.
   - **Deleting.** "Delete" on a kind, or "Delete everything", opens the shared confirmation ("Permanently delete {kind} kept from {name}?") with a destructive button.
   - **Endpoints.** They live in `apps/core/src/control/server/routes/browser-archives.ts`, registered in `apps/core/src/control/server/browser-route-dispatch.ts`. They use the same session, origin, `agents:admin` and hosted reauthentication checks as `browser-agents.ts`:
     - `GET /ui/api/archives`
     - `GET /ui/api/archives/{archiveId}`
     - `GET /ui/api/archives/{archiveId}/conversations/{conversationId}`
     - `DELETE /ui/api/archives/{archiveId}/kinds/{kind}`, where kind is `conversations` or `memory`
     - `DELETE /ui/api/archives/{archiveId}`
   - **Deletes.** The A1 repository deletes:
     - memory rows whose `agent_id` is the archive id
     - `employee_archive_messages` rows

     After the commit the route removes the recorded attachment refs exactly, through `ctx.agentSettings.removeStoredData`. When the last kept kind is deleted, the archive record goes too.
   - **API description.** Add the paths to `apps/core/src/control/server/openapi.ts`.

   **Proofs.**
   - `apps/core/test/integration/employee-archive.postgres.integration.test.ts` (A1): "deleting one kept kind or the whole archive removes its records and returns the exact attachment refs".
   - `apps/core/test/integration/browser-archives-route.postgres.integration.test.ts` (C): "Archives lists and shows kept data and permanently deletes one kind or all".

5. **Responses** from `apps/core/src/control/server/routes/browser-agents.ts`:
   - 404 for an unknown employee or one in another app.
   - 409 `CONFLICT` with one plain sentence per refusal:
     - "The default AI employee cannot be deleted."
     - "{name} is working. Disable it and try again when its work stops."
     - "{name} owns the channel connection for a conversation other employees still use. Remove them from that conversation first."
     - "Settings changed while deleting. Try again."
   - 200 `{ deleted: { id, name, counts, archiveId | null }, cleanupFailed: string[] }` once committed.
   - Any other error before the commit uses the existing error response, and nothing has changed. The handler's catch-all returns 400, so map refusals before it.
   - Copies on other workers are not part of the response. Each worker logs its sweep and retries at its next start.

   **Web.**
   - On success, the web app invalidates the agent and navigation queries, opens the Roster and shows `toast.success('{name} was deleted')`. When kinds were kept, the toast adds "Kept data is in Settings → Archives".
   - When `cleanupFailed` is not empty, it shows `toast.warning` naming the items instead.
   - On refusal or failure, the dialog stays open and shows the server's sentence.
   - Archive deletes follow the same rules, with 404 for an unknown archive or kind.

   **Proofs.**
   - In the B route test: "refused deletions explain why and change nothing", and "a cleanup failure after the commit is reported and the employee stays deleted", which uses a throwing browser profile store.
   - One e2e: `apps/core/test/e2e/console-employee-delete.postgres.e2e.test.ts`, test "items 1 to 5 delete an employee keeping its memory, then view and delete the kept memory in Archives". W1 creates it and W2 extends it.
     - Setup:
       - Reuse `withSignedInConsole` and its seeding pattern, plus the Roster checks from `console-roster.postgres.e2e.test.ts`.
       - Seed an employee with a Slack account whose token is a Gantry secret, memory, messages and a profile file, plus a second employee.
       - Add an optional `agentSettings` input to `apps/core/test/harness/control-http-server.ts`.
       - Have `withSignedInConsole` pass the real `createControlAgentSettingsPort()` and a real runtime app with `loadState`, as `console-mcp-attachments.postgres.e2e.test.ts` does with `getDefaultRuntimeApp()`.
     - W1 part:
       - open the dialog and cancel; the employee stays
       - reopen, untick Memory and confirm; check the toast and that the Roster row is gone, also after a reload
       - check the default employee's disabled button and its reason
       - check the refusal sentence for an employee with a leased run
     - W2 part:
       - open Settings → Archives from the navigation; the employee is listed with Memory and its count
       - open it, delete the memory kind through the confirmation, and check that the archive disappears

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| A1 | Archive records for kept data | The archive tables, the `browser_profiles.agent_folder` column and one migration. A repository that archives kept memory (re-owned in place) and kept messages (copied) inside a deletion transaction, reads archives with counts and entries, and deletes one kind or all, returning exact attachment refs. | 2, 4 | `apps/core/src/adapters/storage/postgres/schema/employee-archives.ts`, `apps/core/src/adapters/storage/postgres/schema/browser.ts`, `apps/core/src/adapters/storage/postgres/schema/index.ts`, `apps/core/src/adapters/storage/postgres/schema/migrations/`, `apps/core/src/adapters/storage/postgres/repositories/employee-archive-repository.postgres.ts`, `apps/core/test/integration/employee-archive.postgres.integration.test.ts` | Add "archived memory and messages are never reachable by a live employee" (2) and "deleting one kept kind or the whole archive removes its records and returns the exact attachment refs" (4). | - | No | |
| A2 | Delete an employee's data with choices | One transaction deletes everything always deleted, deletes or archives each optional kind, removes the settings entry and writes the deletion event. It refuses the default employee, work in progress, a sole-owner shared conversation and a changed revision. | 2, 3, 5 | `apps/core/src/adapters/storage/postgres/repositories/agent-deletion-repository.postgres.ts`, `apps/core/src/application/agents/delete-agent.ts`, `apps/core/src/config/settings/agent-settings-removal.ts`, `apps/core/src/domain/events/runtime-event-types.ts`, `apps/core/test/integration/agent-deletion.postgres.integration.test.ts` | Add "deletes everything the employee owned except the kinds it keeps, and keeps shared credentials and history" (2), "a settings reload after deletion does not bring the employee back" (3) and "refuses the default employee and an employee with work in progress and changes nothing" (5). | A1 | No | |
| D | Close connections and remove saved logins everywhere | Disconnect by account in every process when settings drop an account. The saved-login ownership rule. Owner recorded on every new snapshot and local copy. A worker sweep at each settings change and at start. | 2 | `apps/core/src/app/bootstrap/channel-wiring.ts`, `apps/core/src/runtime/settings-reload-watcher.ts`, `apps/core/src/runtime/settings-revision-listener.ts`, `apps/core/src/app/index.ts`, `apps/core/src/runtime/browser-profile-ownership.ts`, `apps/core/src/runtime/browser-profiles.ts`, `apps/core/src/runtime/browser-profile-sync.ts`, `apps/core/src/domain/ports/browser-profile-snapshot.ts`, `apps/core/src/adapters/storage/postgres/repositories/browser-profile-snapshot-repository.postgres.ts`, `apps/core/src/app/bootstrap/live-turn-browser-finalizer.ts`, `apps/core/src/jobs/execution-browser-cleanup.ts`, `apps/core/test/unit/app/channel-wiring-account-disconnect.test.ts`, `apps/core/test/unit/runtime/browser-profile-ownership.test.ts`, `apps/core/test/integration/browser-profile-sweep.postgres.integration.test.ts` | Add "a deleted employee's open channel closes on the next settings change and its account can no longer send" (2), "matches a deleted employee's saved logins by recorded owner, history or unambiguous name only" (2) and "a worker removes its copies of a deleted employee's saved logins at the next settings change and at start, and keeps other and re-created employees' copies" (2). | A1 | No | |
| B | Delete an employee through the console API | `DELETE /ui/api/agents/{agentId}` with kept kinds. It traces saved logins, writes `settings.yaml`, publishes the wakeup, removes exact stored bytes, reports cleanup failures, reloads routes and returns plain refusals. Employee views say which one is the default. It also adds store delete methods. | 2, 3, 5 | `apps/core/src/control/server/routes/browser-agents.ts`, `apps/core/src/control/server/routes/browser-agents-helpers.ts`, `apps/core/src/application/control-plane/control-plane-storage-model.ts`, `apps/core/src/app/bootstrap/fleet-boot.ts`, `apps/core/src/control/server/index.ts`, `apps/core/src/adapters/artifacts/files/local-file-artifact-bytes.ts`, `apps/core/src/domain/ports/browser-profile-artifact-store.ts`, `apps/core/src/adapters/artifacts/browser-profiles/local-browser-profile-artifact-store.ts`, `apps/core/src/adapters/artifacts/browser-profiles/s3-browser-profile-artifact-store.ts`, `apps/core/src/domain/ports/skill-artifact-store.ts`, `apps/core/src/adapters/artifacts/skills/local-skill-artifact-store.ts`, `apps/core/src/adapters/artifacts/skills/s3-skill-artifact-store.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/test/integration/agent-deletion-route.postgres.integration.test.ts`, `apps/core/test/unit/control/openapi.test.ts` | Add "deleting through the console removes the employee's files, saved logins and skill packages from storage and keeps a re-created employee's files" (2, 3), "refused deletions explain why and change nothing" (5) and "a cleanup failure after the commit is reported and the employee stays deleted" (5). Extend the OpenAPI path test. | A2, D | No | |
| C | Archives API | Endpoints to list archives, show one and a kept conversation, and permanently delete one kind or all, removing recorded attachment bytes after the commit. | 4 | `apps/core/src/control/server/routes/browser-archives.ts`, `apps/core/src/control/server/browser-route-dispatch.ts`, `apps/core/src/control/server/openapi.ts`, `apps/core/test/integration/browser-archives-route.postgres.integration.test.ts`, `apps/core/test/unit/control/openapi.test.ts` | Add "Archives lists and shows kept data and permanently deletes one kind or all" (4). Extend the OpenAPI path test. | B | No | |
| W1 | Choose what to delete from the employee page | A Delete section on the Settings tab. A named confirmation with the two-kind checkbox list on a shared confirmation composition (the availability dialog moves onto it). Success, warning and refusal messages. | 1, 3, 5 | `apps/web/src/ui/compositions/confirm-dialog.tsx`, `apps/web/src/features/agents/detail/agent-status-dialog.tsx`, `apps/web/src/features/agents/detail/agent-delete-dialog.tsx`, `apps/web/src/features/agents/components/agent-settings.tsx`, `apps/web/src/features/agents/detail/tabs/agent-settings-tab.tsx`, `apps/web/src/features/agents/routes/agent-detail-route.tsx`, `apps/web/src/features/agents/agents-queries.ts`, `apps/core/test/e2e/console-employee-delete.postgres.e2e.test.ts`, `apps/core/test/harness/control-http-server.ts`, `apps/core/test/harness/signed-in-console.ts` | Create "items 1 to 5 delete an employee keeping its memory, then view and delete the kept memory in Archives" with the delete part (1, 3, 5). The employee-tabs e2e keeps passing with the availability dialog on the shared composition. | B | Yes | |
| W2 | Settings → Archives page | An Archives item next to Authentication & Access. A page on `PageHeader` and `DataTable` listing deleted employees with kept kinds and counts, archive and conversation views, and permanent deletion through the shared confirmation. | 2, 4 | `apps/web/src/features/archives/`, `apps/web/src/app/app-navigation.tsx`, `apps/web/src/app/routes/administration-routes.ts`, `apps/core/test/e2e/console-employee-delete.postgres.e2e.test.ts` | Extend the same e2e with the Archives part (2, 4). | C, W1 | Yes | |

New moving parts: archive records for kept data, and an owner on each saved login - two new tables, `employee_archives` and `employee_archive_messages`, plus an `agent_folder` column on `browser_profiles`, all in one migration (Done-when 2 and 4)

## Notes

- Ruling: Offboarded employees can be deleted - deletion is how an owner clears what offboarding keeps.
- Ruling: The default employee cannot be deleted - the storage readiness check requires `agent:main_agent`, and the internal app channel is bound to it.
- Ruling: Kept memory stays in place, owned by the archive id with status `archived`. Kept messages are copied into the archive - memory has no foreign key to agents, but messages cascade with the always-deleted accounts and would stay readable through shared conversation history.
- Ruling: "Conversations and messages" means messages through the employee's own channel accounts. Sessions, summaries and digests are runtime state and are always deleted.
- Ruling: Attachment bytes of kept messages stay in place and are referenced by exact ref - copying bytes is unnecessary when no live row points at them.
- Ruling: Files are deleted by each indexed `storage_ref`, never by folder - a re-created employee with the same id writes under the same folder, and its files must survive.
- Ruling: Saved logins are traced by recorded owner, then history, then an unambiguous name - a name prefix alone would match another employee whose folder shares it. The one case that cannot be traced is described under item 2.
- Ruling: Workers learn about deletions from the `identity.deleted` event, not a new table - the event already persists, every worker can read it at start, and its `deletedAt` keeps re-created employees' copies safe.
- Ruling: Open connections close through the existing settings-change paths in every process - the deleting process often does not hold the channel. Fleet acts on the revision wakeup; local mode acts within the file watcher's 5-second poll.
- Ruling: Operational memory records are always deleted - they are processing state, not memory.
- Ruling: An archive record is created whenever a kind is kept, even if empty, and goes when its last kind is deleted.
- Ruling: Activity and audit history always stay. Run links are cleared first because `runtime_events.run_id` cascades.
- Ruling: The employee's service person record stays, offboarded with retired aliases - blocking keys point to it, and it holds no credentials.
- Ruling: Only Gantry-stored secrets that nothing else references are deleted. `env:` and `aws-sm:` values live outside Gantry, and model keys are app-wide.
- Ruling: App-level MCP servers, tools, skills and tool secrets stay, and only the employee's bindings go.
- Ruling: Open approval requests are cancelled, and remembered approval choices are deleted.
- Ruling: Deleting is refused while a run is in progress - removing rows under a live lease makes that run fail mid-write.
- Ruling: Other employees' delegate lists drop the deleted employee.
- Ruling: Deletion is refused when the employee's account solely owns a conversation others still use - choosing a new owner account is out of scope.
- Ruling: Cleanup after the commit is reported, not retried - a retry would need a background job. Worker sweeps retry at each worker's next start.
- Ruling: The person does not type the name to confirm - the title and button name the employee.
- Ruling: Archives lives at `settings/archives` in `administration-routes.ts`, with its navigation item after Authentication & Access.
- W1 and W2 follow the Roster, Tools and Onboarding design language. They reuse one confirmation composition, the shared `Checkbox`, `PageHeader` and `DataTable`, and run unslop and simplify. Their pull requests include light and dark screenshots of the delete dialog and the Archives page.
- The generated migration belongs to A1 only.
- Estimated hand-written changes outside tests, excluding the migration: A1 about 340 lines, A2 about 400, D about 320, B about 390, C about 240, W1 about 330, W2 about 360.
