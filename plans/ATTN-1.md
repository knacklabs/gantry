# Owners see and fix what their AI employees get stuck on, and can manage tool servers fully

<n> parts · Risks: ... · New moving parts: ...

## What changes for you

- When an AI employee cannot do something (a refused access request, an approval card that could not be delivered, a missing login, or an internal error), Gantry records it and shows it on the Console Waiting on you page instead of telling the chat user.
- The sidebar shows a count of open items on Waiting on you, and Overview shows a tile for them; each item links to the screen where the owner fixes it and clears when fixed or dismissed.
- On a tool server (MCP server) page the owner can choose and change which of its discovered tools employees may use, at any time, without replacing the server.
- An attached tool server lists its tools in the employee Access, Capabilities window, so the owner can grant them per employee.
- The owner can delete a tool server with a clear confirmation that says which employees lose it.
- Tool server errors in the Console are written in plain words with the next step.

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
