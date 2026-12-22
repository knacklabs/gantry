# Owners see and fix what their AI employees get stuck on, and can manage tool servers fully

<n> parts · Risks: ... · New moving parts: ...

## What changes for you

- In the connect dialog and the Replace configuration dialog, Gantry lists the server's tools after the address is entered, as a checklist with every tool checked, in place of the free-text allowed tools field.
- When Gantry cannot list the tools (local process, needs a login, cannot be reached, or the list is cut short), the dialog says why and keeps the typed tool names field.
- A server connected from the Console starts with exactly the checked tools allowed, so attached employees get them straight away.
- In employee Access, Capabilities, each attached tool server sits under its own header with the server name, its allowed tools listed below and one switch for the whole server.

## Why

Owners do not know which tools a server offers, so they cannot pick them when connecting, and a server connected with no tools leaves employees with nothing until the owner finds the server page.

## Done when

1. **When the owner connects or replaces a tool server, the dialog lists the server's tools once the address is entered, all checked, and the server is connected with exactly the checked tools allowed, so an employee attached afterwards can use them without further steps.**
2. **When the tools cannot be listed before connecting, the dialog says why in plain words and takes typed tool names, and connecting still works.**
3. **An attached tool server shows in the employee Access, Capabilities window under a header with the server name, with its allowed tools listed below and one switch that grants or removes the whole server for that employee only.**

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
