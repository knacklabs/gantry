# Chat users see only an AI employee's final reply, never its working notes

<n> parts · Risks: ... · New moving parts: ...

## What changes for you

- Text an AI employee writes before it uses a tool is a working note and is never posted to the chat; the person sees only the final reply, which appears whole instead of typing out word by word.
- Slack and Teams still show that the employee is working through their status line while it works.
- When the employee hits an access gap, the chat shows only the one neutral line.

## Why

Text the model writes before a tool call is streamed to Slack as it arrives and finalized at the tool's interaction boundary, so notes like 'I don't have reviewed access to call them yet. Let me request that now.' reach the chat user before Gantry knows a refusal will follow.

## Done when

1. **When an employee writes a note, then uses a tool and gets an access-gap refusal, the chat thread and the saved transcript hold only 'I cannot do that yet, I have let the team know.'**
2. **In a normal turn with tool calls, the chat receives only the final reply, and the status line shows the employee is working until it arrives.**
3. **A turn with no tool call still delivers its whole reply.**

## Risks

<!-- Each one-way step: deleting data, a destructive migration, a new vendor. -->

Risks: none

## For the builders

<!-- Everything from here down is for the agents. The owner doesn't see it when approving, and
tightening it needs no new approval. -->

### Done-when details

<!-- Under each Done-when item's number: its evidence, edge cases and the tests that prove it.
For runtime items, name: (a) the primary end-to-end journey plus 1–2 realistic mid-flow
transition or failure cases with concrete observable assertions (both persisted and visible state
after reload or re-query whenever a change touches visible and persisted data; refusal reason and
unchanged state on failure), and (b) real entry points with third-party edge-only fakes and no
internal-module monkeypatching.
Whenever packaging, build, entry-point, or app-shell files change and selective CI omits it
(including packaging/build-only changes), name a built-artifact or production-build smoke command,
run it, and record it in a separate `Smoke check:` paragraph before `Proof list:` in the commit
body and in the handoff, keeping the named runtime test in `Proof list:`; never add a `check:`
line inside `Proof list:` for a runtime item, neither replacing nor alongside its named runtime
test.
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
