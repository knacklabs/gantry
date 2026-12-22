# Connect Slack from Create AI employee with the same guided steps as onboarding

<n> parts · Risks: ... · New moving parts: ...

## What changes for you

- When you choose Slack as the channel provider while creating an AI employee, you get the same guided flow as onboarding: a button that opens Slack app page with your employee app settings already filled in, and a Where to find the tokens button that opens the right-hand drawer.
- The extra account label name box goes away, and the bot takes the employee name.
- The app token and bot token boxes show which token goes where, check the xapp- and xoxb- starts as you type, and give short plain-language errors.

## Why

Create AI employee shows a plain provider dropdown, a label box and raw password fields, so people paste the wrong token, put tokens in the wrong box or give the bot another name, while onboarding already has a safer guided flow.

## Done when

1. **In Create AI employee, picking Slack shows a Create Slack app button that opens Slack create page with the employee manifest prefilled, using the employee name.**
2. **The same Where to find the tokens and what it sets up drawers open from this step, and there is no account label or display name field.**
3. **Pasting a wrong-looking token shows an inline plain-language message naming which token it is and what it should start with, and Save stays off until both tokens look right.**
4. **Saving creates the Slack account named after the employee and moves on to choosing a conversation; non-Slack providers keep their current fields.**
5. **Onboarding step 2 behaves exactly as before.**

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
