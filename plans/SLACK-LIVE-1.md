# Slack: show right away that the employee got the message and is working on it

<n> parts · Risks: ... · New moving parts: ...

## What changes for you

- A Slack message addressed to the employee gets the eyes reaction within about half a second of arriving, instead of after the turn starts.
- While the employee works on a reply, the Slack thread shows an "is thinking" status until the reply lands. If the workspace has not granted the permission, the status is skipped quietly and the eyes reaction still shows.
- The eyes-to-hourglass swap is removed, so the eyes reaction stays until the reply.
- The Slack app manifest and install scopes add the assistant write permission and the Agents and AI Apps feature. Existing workspaces must reinstall the app to get them.
- A new decision replaces the rule "Slack typing: none" in docs/decisions/0110-live-ux-capability-dispatcher.md and locked decision 1 in docs/specs/live-2-liveness-hardening.md.

## Why

The eyes reaction is added only when the turn starts (group-liveness-state.ts start calls onFirstProgress, live-reaction-lifecycle.ts), after Slack ingest looks up the sender name and downloads files and after queueing, so people see nothing for several seconds; Slack declares typing none in channels/slack/live-ux.ts, so there is no working signal during the run; assistant:write is not in cli/slack-install-scopes.ts though thread-progress-status.ts already calls assistant.threads.setStatus; the plan must settle what counts as addressed in a registered channel without a mention before showing eyes early.

## Done when

1. **An addressed Slack message shows the eyes reaction before the employee looks up the sender name or downloads files, target under half a second from arrival.**
2. **While a reply is being prepared, the Slack thread shows "is thinking" until the reply lands, using the existing liveness heartbeat.**
3. **If the workspace lacks the permission, no error reaches the user and the eyes reaction still shows.**
4. **The hourglass swap is gone and the eyes reaction stays until the reply.**
5. **The Slack manifest and install scopes include the assistant write permission and feature, and ADR 0110 and the live-2 spec record the new decision.**

## Risks

<!-- Each one-way step: deleting data, a destructive migration, a new vendor. -->

Risks: none

## For the builders

<!-- Everything from here down is for the agents. The owner doesn't see it when approving, and
tightening it needs no new approval. -->

### Done-when details

<!-- Under each Done-when item's number: its evidence, edge cases and the tests that prove it.
Workers and reviewers get the entries of the items they cover. An item with nothing to add has
no entry. -->

1. <Evidence, edge cases and the tests that prove item 1.>

## Tasks

<!-- One row per task. Covers: the Done-when numbers it delivers, at most three. Scope: the paths
it may change. Before writing each Scope, search the code for the files the task needs. The plan
check refuses two tasks whose Scope paths have the same prefix up to the first wildcard, unless
one waits for the other through After, directly or through another task; it names both tasks.
Paths with a segment named `tests`, `test`, `__tests__` or `spec` do not cause Scope overlaps
and can be shared without an After link. Explicit After links still apply.
When tasks need the same production file, put it in the first task's Scope with the shared names and stubs;
tasks that need them wait for that task through After and then own only their files. Keep a file
that a script can make at build time out of the repo and out of every Scope; when the repo keeps such
a file on purpose, give its change to one part that the others wait for. Tests: the
tests it adds or changes. After: the tasks it waits for. When two tasks share a function, field,
file format or command, the first task pins it: it commits the shared names and stubs plus one
test that crosses both sides, and the tasks that use it list it under After. Split tasks so each
owns its files; shared lines (command table, guide list, registry) go to one task or a small last
wiring task; After only when a task needs another task's code. The
Developer column is optional: the lead fills or changes a GitHub username here, below For the
builders, without another approval. Leave it blank for an unassigned part. Forge next uses
the caller's GitHub login; another developer may start it with a warning. Existing tables
without Developer still work. The moving-parts line stays last: "none", or each new dependency, service, datastore,
queue, background job or abstraction layer, with the Done-when item that needs it. -->

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|

New moving parts: none

## Notes
