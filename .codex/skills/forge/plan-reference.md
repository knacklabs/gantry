# Planning reference

Open the section for the work you are doing. Start with [Discovery](fde.md) for an unclear idea.

## Planning a story

Follow the agents skill (.codex/skills/agents/SKILL.md) for any agent, chat, voice or in-app assistant work. When a part adds one, the plan names the skill's sections that apply and the model service it uses.

A cold read passes when no note is at the bar (blocking): the plan is wrong, contradicts itself,
or a builder could not act on it. Readers prefix numbered findings with `Blocking:` or
`Advisory:`. Advisory notes never hold. Harm 4 or 5 holds in every round, rare or normal use.
In round one, normal use also holds at Gain 5 or Gain 4 with Work 1 or 2, or without scores.
Gain 3 with Harm 3 and rare cases (including `Adds work: F 1 x`) below Harm 4 are follow-ups.
From round two, only `Not fixed <n>:` and `Disputed keep <n>:` can also hold below Harm 4.
Use `Disposition: cut` only to remove or narrow plan text. If a repair would add a table,
column, flow, sign-in or question, defer it or ask the owner.

Use `Disposition: keep - must prove <PART>: <check>` to give a kept plan note to a builder.
Use `all` for the parts that no other part waits for. For a check that needs work
from several parts, name the first part that waits for all of them. If there is
no such part, the last part listed that no other part waits for must prove the check.
For a check that can only run after merge, use
`Disposition: keep - must prove after merge <PART> (owner <name>): <check>`.
The pull request keeps that check and its owner. For a check due before merge, close reads the
builder's proof even when it skips model review. An owner split moves the check to the follow-up
task. Other kept notes stay accepted risks.
Never assign `forge test --full` as a pre-close check on a worker branch (including a story's final
part): `forge test --full` runs only on the latest commit of the default branch and refuses worker
branches. For branch full-suite proof, name `forge.toml`'s configured `test` command directly, or
assign `forge test --full` as an after-merge check on the default branch.

Start with `forge start "<their words>"`. A spec is optional: when Forge chooses a plan, its branch adds
its missing roadmap entry, so no separate roadmap fix, spec read or spec confirmation is needed.
The entry travels with its tasks to the default branch, including tasks waiting on another story.
Write the problem, today's workaround and its cost in the plan's Why; the title seeds that
section. Before the runner writes the plan, it gives the planner the paths in started, unmerged
parts of other stories. New and upgraded repos get this check.
After a story starts, its runner writes the plan, cold-reads it, answers blocking notes
and records choices in Notes. After the read passes, the runner sends one notice for the human to
approve the plan. Forge never approves it. A story already linked to a confirmed spec keeps its
link and uses the same background read and approval flow. Specs and decisions keep their manual
cold-read and confirmation flow.
Promotion keeps the fix's existing roadmap entry: before using `--from-fix`, put that entry
on the fix's branch and commit it. Promotion adds no entry or separate roadmap copy.
Forge refuses promotion while the fix's roadmap has uncommitted changes.

End each item of a plan's What changes for you with its source in plain words, such as
`(Source: the client's note on late orders, 12 Oct)`, or with the sourced item that needs it,
such as `(Needed by: the Customers screen)`. A source is a client note in
`docs/product/DISCOVERY.md`, an answer in `docs/product/BRIEF.md`, a decision in
`docs/decisions/`, a screen marked Build now at sign-off, a fixed rule in
`docs/product/CONSTITUTION.md`, or the human's own request with its date. An item that has a
source needs what it cannot work without: its validation, an error or empty state, an index for a
filter that a list shows, or accessibility basics. Name each screen, field, endpoint, tool and
setting that the plan adds in one of these items. Plan nothing that a source asks for but the
work does not need: Is it needed at all? Deleting beats fixing. The canvas can show
later screens; plan only the screens marked Build now. The starter's fixed rules are the base:
plan nothing beyond them just in case.

Readers should return plain `No findings.` alone when a read finds nothing. `forge read` also
accepts replies with at least one no-findings line when every numbered or bulleted item says
there are no findings, ignoring other note lines. A numbered or bulleted blocking finding in round one still
needs a disposition and another round.

For a started story, the runner amends the plan, writes a disposition for each blocking note,
records choices in Notes and starts the next cold read. Do not ask the owner to decide each choice
in turn. If the writer asks a question, add the answer under the existing `Question for the owner`
heading in the plan's Notes, commit the plan and story record together, and leave the heading for
the resumed write turn. The next Forge use wakes the runner.

At the cold-read round limit Forge assigns open notes to the builders as must-prove checks.
After a passing read, show the plan
unchanged from its title through `## For the builders`, along with the choices in Notes, and ask
for approval. Do not ask about those choices one at a time or approve the plan for the owner.

Use one framing line before you show the story:
`Approving: <title>, <n> parts, <risks>`.

The owner approves only the top of the story doc. Show it from its title down to
`## For the builders`, unchanged. Show the whole doc if it has no such heading. In Claude Code,
exit Plan Mode with that text as the plan. In Codex, ask the owner to type the
`approve <KEY> <code>` line from `forge next`. Only the owner's own reply counts. If Codex is
already in Plan Mode, you can ask the question from `forge next` instead.

In Antigravity, offer either option from `forge next`:

- For a tap, show only the unchanged plan, from its title, in the same turn immediately before
  one `ask_question` call. Ask one single-choice question, "Approve this plan?".
  Use the options "Approve plan", "Request changes", "Stop" in that order.
  Keep the story key and code out of the question.
- For a typed reply, show the unchanged plan and give the exact `approve <KEY> <code>` line.
  The owner must send that line alone.

After either approval, look for "Recorded the approval" and tell the owner what Forge recorded.
Run `forge next` to check that the plan no longer waits. After a change, show the current plan
and its new code. If Forge cannot verify the answer, give the owner the
`forge story approve <KEY>` command from `forge next`. In any host, the owner can run it in
their own terminal to read and confirm the current plan.

After the owner types the Codex approval line, run `forge next`. If the code no longer matches,
show the current text and give the owner its new line. If the story still waits and Forge gives
no reason, ask the owner to review and trust the new hook with `/hooks` in Codex. Codex skips a
new hook until the owner trusts it. Forge trusts hooks only in the threads it starts. Check that
the installed Forge version matches the version the repo pins.

The approval binds "What changes for you" and
"Done when", so tightening anything below `## For the builders` needs no new approval, while
changing a result or "What changes for you" does. Once a round of cold read has passed, an edit only
below `## For the builders` needs no new round either, and `forge read` refuses to run one; an
edit above it does. From round two, for stories, specs and decisions alike, the reader checks
whether each earlier finding is closed. New notes hold only at Harm 4 or 5, even in rare cases.
A round-one fix that breaks the main path counts as a P0.
Blank question replies count as unanswered. The approval hook's pin notice appears only after
recording succeeds; if the repo pins a newer release, install that pinned release.

- Done when: a few results the client or their user can observe, each answering the plan's Why
  and, when linked to a spec, tracing to its behaviour or success measure.
  Each item is one bold plain sentence and nothing more, with no code names, file paths or
  test names. "Code exists" is not a result.
- Keep new story plans to at most six Done when items. `forge read` refuses larger plans in one
  line asking you to split them into smaller stories; already approved larger stories stay as they are.
- Each item's evidence, edge cases and the test or check that proves it go under the same number in
  `### Done-when details`, the first section under `## For the builders`. For runtime items, include:
  (a) the primary end-to-end journey plus 1–2 realistic mid-flow transition or failure cases with
  concrete observable assertions (both persisted and visible state after reload or re-query whenever
  a change touches visible and persisted data; refusal reason and unchanged state on failure), and
  (b) real entry points with third-party edge-only fakes and no internal-module monkeypatching.
  Whenever packaging, build, entry-point, or app-shell files change and selective CI omits it
  (including packaging/build-only changes), include a named built-artifact or production-build smoke
  command (run and recorded in a separate `Smoke check:` paragraph before `Proof list:` in the
  commit body and in the handoff, keeping the named runtime test in `Proof list:`; never add a
  `check:` line inside `Proof list:` for a runtime item, neither replacing nor alongside its named
  runtime test). Workers and reviewers
  get the entries of the items their task covers. An item with nothing to add has no entry.
- Done-when or Notes names supported inputs and exclusions. A dismissal that narrows those
  inputs needs an amendment to the story doc before the review can close.
- Put Risks right after Done when, then the `## For the builders` heading, so the owner's
  sections come first and everything for the agents sits below.
- Tasks: before writing each task's Scope, search the code for the files it needs. The plan check
  refuses two tasks whose Scope paths share a prefix up to the first wildcard, unless one waits
  for the other through After, directly or through another task; the refusal names both tasks.
  Paths with a segment named `tests`, `test`, `__tests__` or `spec` do not cause Scope overlaps.
  Parts can share these test paths without an After link. Explicit After links still apply.
  Parts can also list these exact paths without a Scope overlap or a
  `Shared file:` note: `src/forge/templates/skill.md`, `docs/commands.md`,
  `.claude/skills/forge/SKILL.md`, or `.codex/skills/forge/SKILL.md`.
  Forge generates `docs/commands.md` only in its own repo.
  A refusal caused by a Scope overlap names the shared path, or the glob when its literal prefix is empty.
  Put a shared production file with its names and stubs in the first task that needs it. Tasks that need it
  wait for that task through After, then own only their files. Each row names the Done-when items
  it Covers, its Scope (the paths it may change) and its Tests. A task that covers nothing is cut;
  work wanted later goes to Notes, or the linked spec's Out of scope.
  Keep a file that a script can make at build time (a generated API contract or the types made from
  it) out of the repo and out of every Scope, when nobody needs it stored. When the repo keeps such a
  file on purpose, give its change to one first part that the other parts wait for. Three or more
  parts that list the same file make the plan read print a `Shared file:` note. The `Shared file:` note
  is advice: it does not stop the read or the approval, and it looks only at the plan being read.
- The Tests column names one end-to-end case per Done-when item that changes runtime behaviour,
  and none for settings, docs, deletions or test-only items: the check the item names proves those.
- Give each part one demonstrable outcome and 1–3 short Done-when lines that describe it.
  Estimate about 4–8 hand-edited production files. Exclude generated migrations, snapshots and
  Forge records. Smaller parts are fine. If a part needs more than about 250 new hand-written
  test lines, ask which cases can share setup and which already prove the same behaviour.
  The cold reader names separate outcomes and suggests a split, even if they fit in one line.
  These sizing signals are guidance. Forge still prints a reminder at part start and close warns
  when a part is larger than about 400 changed lines, counting additions and removals outside
  tests, Markdown files, docs/, plans/ and .factory/.
  When edits are small and touch the same files or depend directly on each other, keep them in one
  part instead of splitting into extra pull requests and CI runs. When adding or planning a new task
  (or small fix) for a story, check already-available unstarted tasks in that story that touch the
  same files or Scope and club them together below `## For the builders` when the combined size stays
  within part limits (about 4–8 hand-edited production files and about 400 changed lines).
- Keep each part's builder notes to its goal, files and one test per rule.
- When a plan adds a new feature to a TypeScript or Python starter app, name its plural,
  singular and fields in the builder notes, and give the worker's first-step command:
  `forge task feature <plural> --one <singular> --field '<field>:<kind>'`.
  Quote every `--field` value with single quotes, including simple fields. For example:

```sh
forge task feature clients --one client --field 'name:text'
forge task feature jobs --one job --field 'name:text' --field 'description?:long-text' --field 'status:status(planned|active|done)' --field 'client?:link(clients)' --field 'hoursBudget?:number' --field 'budget?:money' --field 'dueDate?:date' --field 'contactEmail?:email' --field 'billable:yes-no'
```

  The command builds the feature's API, agent tools, change history and tests. It writes no pages;
  the agent builds the screens for APIs that people use, in the client's design.
  A feature needs a text field for its name. The nine kinds are text, long-text, number, money,
  date, yes-no, email, status and link; `?` makes a field optional. Add other kinds by hand.
  The worker runs the command; the human makes no technical choices and never types it.
  Keep the generated organisation checks, change history and five permissions. If the plan
  changes the role permissions, name that change for the worker to make in the feature's
  permission mapping. A non-starter or older starter missing the required parts gets a refusal
  naming what is missing; build that feature by hand in its existing layout.
- A plan that removes a feature names its plural and follows [Removing a feature](prototype-reference.md#removing-a-feature):
  the check, the fixed list (including the feature's `scope:<plural>` tag in `.oxlintrc.json`, or
  `eslint.config.mjs` when an existing app still uses ESLint), then the check again and the app's tests.
- In a starter app, each feature's agent tools are in its one tools file
  (`libs/<plural>/server/src/<plural>.tools.ts`, Python `apps/api/app/<plural>/tools.py`),
  and the feature command writes it. When a story adds a route that agents need, the part
  names the hand-made tool, its name in the form `<feature>_<verb>`, its permission and its
  annotations. When the owner wants a default tool hidden, the part says so.
  Every generated or hand-made tool follows these rules:
  - Names start with the feature. A description says what the tool does, when to use it and
    how it relates to the other tools, as for a new user.
  - Arguments use snake-case names, with `<singular>_id` for an id. Strict input and output
    schemas come from the feature's own schemas.
  - Use a search tool, not a list tool: `query`, the feature's filters, `limit` (20 by default,
    up to 100) and `cursor`. Return `next_cursor`, how many match in all (more than 10,000
    when capped), and how to narrow the search.
  - Return useful fields with names beside ids, `response_format` set to `concise` by default
    and `detailed` on request, `structuredContent` with an `outputSchema`, and a short summary.
  - Return failures as tool results with `isError`, a plain message with the fix and an example
    where useful, `kind`, `retryable` and `retry_after_seconds`. Never return HTTP statuses or
    traces for tool failures; protocol errors are only for an unknown tool or malformed request.
    A missing or revoked agent key is an HTTP 401 before any tool call.
  - A create accepts `idempotency_key`; update, delete and restore are safe to run again.
  - Set all four annotations: `readOnlyHint`, `destructiveHint`, `idempotentHint` and
    `openWorldHint`, to describe what the tool does.
  - Limit each call to 10 seconds, then return a retryable `unavailable` error. Limit each key
    to 120 calls a minute per running API copy. Both errors say how many seconds to wait.
    Work can still finish after the time limit, so a create's retry uses the same key.
  - Keep the contract case `every tool has a description, annotations, schemas and the error
    shape` passing for every tool, including tools added by hand.
  Only starter apps get the MCP server. Upgrade and sync leave app files and
  `services.toml` in place. In an older starter without MCP support, the feature
  command builds the feature without tools and says so.
- When a part adds a create or a send, pay or notify action, it says that the action takes a
  retry key. When it adds a report, it names the report, its result fields and their units.
  When it lets a person sign an agent in, the agent acts as that person, and the part names
  the agent's `viaAgent` text.
- Each feature's resources come from its tools file's `defineFeatureTools` and need no code.
  When a story builds or changes a feature that a task under `## Agent tasks` names, the part
  names its prompt: the name in the form `<feature>_<verb>`, its inputs and its permission.
  Write no other prompt. Add no elicitation and never use sampling.
- Shared seams first: when two tasks share a function, field, file format or command, the first
  task pins it. It commits the shared names and stubs plus one test that crosses both sides, and
  the tasks that use it list it under After.
- Aim for parallel work: split tasks so each owns its files. A line several tasks would edit (a
  command-table row, a guide list or a registry) goes to one task, or to a small last wiring
  task. Use After only when a task needs another task's code.
- In After, use a local task ID, KEY/TASK for one task in another story (for example TURN-1/T4),
  or a bare story key (for example TURN-1) to wait for all tasks in that story. A local task ID
  takes precedence if it matches a story key. You can name a story on the roadmap before its
  plan is ready. `forge next` and `forge task start` hold the task until the named work merges.
- End the Tasks section with its one `New moving parts:` line (see Build simple).
- Risks names every one-way step: deleting data, a destructive migration, a new vendor.
- Use the stack already in the repo. Ask the human only when options differ in cost, lock-in or
  reversibility. Replacing behaviour deletes the old path in the same story.

**The roadmap.** Order stories by value, not by layer. The first story is the smallest slice, end
to end and usable by the client; it brings only the setup, sign-in and data it needs. No
setup-only, platform or "foundation" stories. Cut a story that answers no problem in its Why;
when linked to a spec, it must also serve that spec's behaviour.

`forge next` shows free builder and test places, ready work, and the runner's next action before the problem-file list.
It counts active builder rounds in `Builds running: N of M`.

Forge's background runner starts each ready part after approval and builds, closes and merges
started parts and fixes through `forge land`. Check `forge board` and `forge next` to see progress.
The runner picks up items started by hand as well as items it starts.
One machine runs work rounds on half its available cores (at least one place),
across all its repos; the rest wait in line. Reads and reviews take no agent place.
On GitHub Actions (`GITHUB_ACTIONS=true`), tests use all available runner cores,
without reserving cores for agents or other runner jobs. Laptops keep their existing share.
Builders lend their places during test commands and wait for admission again before continuing.
Returning builders and failed-test repairs go before new builds. New builds pause above twice
the test lane's place count of waiting test items and resume at that count or below.
Every run also waits while load per
core is 1.5 or more, including when external jobs cause the load, or free memory is below its floor.
Busy local CI jobs reduce the available budget until they finish. Within the remaining work, items that other planned work waits on go
first, first-come within each group; runs print their place and why when they start waiting and
each time it changes. Running agents keep their places except during test commands.
A run that dies frees its place once its agent ends. A waiting
run is normal. The background runner continues even if the chat is closed. In an open Claude Code chat,
use the single `forge next --wait` command to hear about new stops, merges, and failures.
When a fix changed a story's plan on the default branch, `forge next` and `forge task start` say
so with the command that merges it into the story branch; run it, then carry on. Forge compares
content history, never commit dates: an older copy on the default branch does not block a start.
When only the story doc differs, `forge task start` merges the default branch into the clean
story branch itself and says so; conflicting edits still need the printed merge command.
When a story pins an older Forge release than the fetched default branch, `forge task start`
first merges that default branch into the clean story branch so the task uses the upgraded
release and rules. Resolve any merge conflicts in the named story folder, commit the merge,
then retry task start. Matching release pins need no upgrade merge.
This also works from an older story checkout or a stale default checkout: task start handles
the upgrade before Forge can forward the command to the checkout's older release.
`forge next` names the unmerged item a part waits on for overlapping files, including another
story's work, using the same overlap rule as `forge task start`.
For open fixes and started parts, `forge next` also compares each branch's changed files
with its merge base on the default branch. It names each pair that shares files, lists up to
three shared files, and says "merge one first". It ignores `.factory/`, `plans/` and
`.test_durations`. This advice does not block start, close or merge.
The comparison includes the old and new paths of a renamed file. It skips branches that
the default branch contains, and fixes whose records are already on the default branch.
`forge next` prints all overlap advice on separate lines after its next state. Its next command and step stay the same.
`forge next` lists a part only when `forge task start` would accept it, and names the reason when it would not.
Add any missing After entries to the plan before you run `forge task withdraw <KEY>/<TASK>`.
Forge saves the part's commits and local changes on this computer, closes open pull requests,
and removes the part's branch and worktree. The command prints how to recover the saved work.
The part can start again after all its After entries merge.
## Cold read findings

Close and the pull request show each finding's reviewer-assigned severity and say if it blocks the merge.
An `After merge:` finding is a post-merge check: it does not block the merge, stays listed under
`Pending after merge:` with its check and owner across review rounds, and is run by its owner after merge.
The migration Harm floor applies when the change adds or edits a migration across its commits.
Close asks the reviewer to score an open finding again if an old review applied that floor
to a change without a migration addition or edit.

**Settled findings stay settled.** Readers and reviewers receive all earlier rounds' notes,
answers and fixed or dismissed findings, including the coordinator's recorded work notes.
Forge ignores repeats of disposed cold-read text or a fixed review title and file; they cannot
block or start another round. A new title keeps the dismissal when the finding is in the
same file and area on the original finding's line or the proof line named in the dismissal.
Both lines must stay unchanged. Edits elsewhere can move them. A more serious finding stays
open, and a P0 must match the original file and line number. Changed or different evidence can
reopen the finding.
Human acceptance still expires when the accepted version changes.

- `Unproven: item <n>: <case>` or `Trap: <trap>: item <n>`: add the case to that Done-when item
  and its test to the Tests cell of the task that owns it. Never resolve one only in Notes.
- `Not needed: <what>` on a large addition: name the item's source or the sourced item that
  needs it, or cut the addition and add one line for it to `plans/ideas.md`. On a small addition it is advice: act on it only when
  that is cheap.
- A finding inside the cold read's "What counts" boundary is cut (fix the doc) or deferred, never
  kept as unnecessary. `keep` only a finding outside the boundary or factually wrong, and give
  the reason as the Leave out line it falls under, the Raise line it lacks, the cited fact that
  disproves it, or the human's `Decided:` line.
- `Disputed keep <n>: <why>`: the reader still disagrees with a finding you kept. Put it to the
  human as one question with options, record the answer in the doc's Notes as
  `Decided: <finding>: <answer> (owner, <date>)`, and give both the kept finding and the disputed
  one the disposition `keep` citing that line.

**Learn the traps.** Before closing the story's last task, look back at the story's
review rounds. For each kind of finding the plan missed that cost two or more fix rounds or hit
two or more tasks, add one trap line to the `## Known traps` section of the repo's AGENTS.md,
outside Forge's block, in the last task's worktree; create the section when it is missing.
Commit it before closing the task. Every cold read checks plans against that section.
Count the story's items' entries per file in the spotted records on the default branch, open or
done; each file with three or more, or one a task was stopped on (its state's `stop`), gets one
trap line naming the file and the kind of problem that kept coming back.
## App constitution

Ask for the app's currency at setup (default INR) and write its code to DEFAULT_CURRENCY in libs/shared/util/src/format.ts and, in a Python app, apps/api/app/core/config.py.

During both halves of the interview, ask one question at a time in plain words for a person who
may not be technical.

Before the prototype, take the product answers from the client notes: what the app is for, who
uses it, the records and fields it needs, the options of each choice list, and the key flows.
Write them in docs/product/BRIEF.md. Record the options for each choice list with the thing it
belongs to. The prototype and sign-off review use the whole brief.

At the start, write docs/product/CONSTITUTION.md with every default from Constitution defaults
filled in, and raise a default with the FDE only when the notes contradict it.

On a new app, check the client notes for five growth topics: the users and records in year
one and year three, heavy background work, other systems that call in or that the app calls,
rules on where the data stays, and parts that can become their own product. Ask about a topic
only when the notes touch it and do not answer it, one question at a time. Write each answer
under ## Growth notes in the constitution. A later story reads these notes before it plans
modules, jobs or links.

In an app with libs/mcp or apps/api/app/mcp, check the client notes for tasks that people
will ask an agent to do again and again. When the notes describe such a task and do not list
them all, ask one question: "Which tasks will people ask an agent to do again and again?"
Write each task under `## Agent tasks` in the constitution as
`- <task>: <feature>; inputs: <the inputs it needs>`. With no task, write `- None`.
Ask it again only when the person wants to change the list.

In an app whose tests run Nx's module-boundary lint, copy the fixed rules into the
constitution's ## Fixed rules section, and ask nothing about them.
In an app that has libs/organisations or apps/api/app/organisations, also copy the built-in lines into ## Fixed rules, and ask nothing about the defaults they answer.

In an app with libs/core/server/src/common/request-log.middleware.ts or set_log_level in apps/api/app/core/logging.py, also copy this line into ## Fixed rules: "- Built in: each API request writes one log line with its method, route, status, time taken and request id, never the query string; LOG_LEVEL picks the lowest level written; password, token, secret, key and authorization values are removed from log details; Mainline sends error alerts from the error lines, so the app has no error-tracking service."

In an app whose .env.example has APP_COMPANIES, ask once: "Is the app for one company, or for many customer companies?" Write the answer under ## Defaults, set APP_COMPANIES to one or many in .env.example and in the host's settings, and ask it again only when the person wants to change it.
When the answer is one company, also copy this line into ## Fixed rules: "- Built in: APP_COMPANIES=one makes a one-company app: corepack pnpm run setup:company (uv run --no-sync python -m app.setup_company in the Python starter) makes the company and its first admin, and people join only from an admin's invite."
In an app made from the Python starter, whose tests run import-linter, copy these fixed rules into ## Fixed rules instead, and ask nothing about them:

- One app split into modules: a FastAPI API on uv, with SQLAlchemy and Alembic on Postgres, and a React web app on pnpm.
- Each module owns its tables, in its own models file.
- Built in: each module keeps its tables in its own Postgres schema, with core tables in core; links between business modules store an indexed id without a foreign key, and links to core keep their foreign key.
- A module uses another module only through its public service, never through its tables.
- The tests run import-linter, so an import of another module's internal files fails them.
- Built in: the API lists each person's waiting records with a count.
- Built in: the API serves an MCP server at /mcp. An admin adds agent accounts with a role and a key that shows once through the Members API; the agent builds the Members screen in the client's design; agents use each feature's tools with that role's permissions, and delete and restore tools stay off until an admin turns them on for the feature.
- Built in: each feature also offers its items, its field guide and its allowed values as MCP resources; agents get a prompt only for a task under `## Agent tasks`; the MCP server never uses elicitation or sampling.
- Built in: every action goes through its feature's service and permission, from the screens, the API and agents; each feature's create takes a retry key; an agent that a person signs in acts as that person, and the change history records both; reports are named, typed reads in their feature's report service.

In any other app, record the
stack, package manager and folder layout that the app already uses, and leave out ## Fixed rules.

Before the prototype plan approval, finish the app's constitution in
docs/product/CONSTITUTION.md. Use the defaults in
[Constitution defaults](fde.md#constitution-defaults), except where
`## Answers` in the brief already gives a settled answer. Skip a defaulted question that `## Answers`
already answers. Ask for the `Personal data` answer at the plan approval after sign-off only
when the app never declared made-up data only. Do not ask at the approval before the prototype,
or at either approval for an app marked as made-up data only. Record the answer in `## Answers`.

If the answer is regulated, such as health or finance data, ask these questions before the first story.
Skip a question only when the brief already has a settled answer:

- In which country or region must the data stay, including backups and copies held by service providers?
- How long must each kind of record stay, and when must the app permanently remove it?

Record the answers in the brief's `## Answers`. Add these three rules to the constitution,
for any stack, before the owner approves it:

- Read history: record who read which record and when, through every path that reads regulated data.
  Keep record identifiers in this history, not the record contents. Restrict access to the history.
  Ordinary API request logs do not provide this history.
- Data location: keep regulated data, backups and service-provider copies in the country or region from the brief.
- Retention: apply the period from the brief to each kind of record and permanently remove old records when it ends.
  Cover backups, copies and read history in the policy. Soft delete alone does not remove old records.

These are requirements for the app to build, not features already built into the starter.
Use the client's answers, not a guessed country or period. Plan the work that these rules need in the first story that handles regulated data.

Use this outline, and do not copy product facts from the brief into the constitution:

```markdown
# <App name> constitution

The product facts are in docs/product/BRIEF.md.

## Principles
- Is it needed at all? Deleting beats fixing.
- Add work only when F x H >= 2 x C. F, for the first 1,000 users: 1 rare, 2 weekly, 3 daily. H: 1 cosmetic or the person's own data, 2 wrong information or a broken step, 3 a P0. C: 1 for 20 lines or fewer with no model call or user step, 2 for up to about 150 lines or one model call or user step, 3 for more, or a new table, job, workflow or flag.
- Choose the simplest option.
- Rules are stated, not policed.

## Defaults
- <the question in plain words>: <the default or the person's answer>

## Roles
| Record type | Role | Actions |
| --- | --- | --- |
| <each record type> | admin | view, create, edit, delete, restore |
| <each record type> | member | view, create |

## Fixed rules
- One app on pnpm and Prisma, split into modules.
- Each module owns its tables, in its own schema file.
- Built in: each module keeps its tables in its own Postgres schema, with core tables in core; links between business modules store an indexed id without a foreign key, and links to core keep their foreign key.
- A module uses another module only through its public service, never through its tables.
- The tests run Nx's module-boundary lint, so an import across modules fails them.
- Built in: the API lists each person's waiting records with a count.
- Built in: each account belongs to one organisation, as an admin or a member, and every query is scoped to that organisation.
- Built in: admins invite people by email and remove members, which signs them out at once; members cannot invite, remove people or change roles.
- Built in: dates and times are stored in UTC and shown in the person's time zone, and money is stored as an exact decimal with its currency code; the helpers in @app/shared-util format them.
- Built in: each table has a CSV export, admin actions write change history, and records are soft deleted.
- Built in: the API serves an MCP server at /mcp. An admin adds agent accounts with a role and a key that shows once through the Members API; the agent builds the Members screen in the client's design; agents use each feature's tools with that role's permissions, and delete and restore tools stay off until an admin turns them on for the feature.
- Built in: each feature also offers its items, its field guide and its allowed values as MCP resources; agents get a prompt only for a task under `## Agent tasks`; the MCP server never uses elicitation or sampling.
- Built in: every action goes through its feature's service and permission, from the screens, the API and agents; each feature's create takes a retry key; an agent that a person signs in acts as that person, and the change history records both; reports are named, typed reads in their feature's report service.
- Built in: each UI or API crash writes one error report to the logs.

## Growth notes
- <the growth topic>: <the answer from the client notes or the person>

## Agent tasks
- <the task>: <feature>; inputs: <the inputs it needs>, or None

## Architecture choices
- <the choice>: <its reason, in one plain line>
```

Copy `## Principles` into every app's constitution word for word, and ask nothing about it. Do not
add it to an approved constitution: the principles reach that app through its briefs, cold reads
and reviews.

Make each architecture choice yourself, from the answers and the code, and write it as one plain
line with its reason. Record the stack that the code already uses. For
parts with no code, use the stack default: an Nx workspace with React (Vite and React Router),
NestJS and Postgres. Use a FastAPI backend only when the person asks for it. A FastAPI backend starts from
forge init --starter python.
Draft the Roles table from the client notes. Where the notes say nothing, admins have all five
actions and members view and create. Keep each feature's role mapping in one place.

Follow the database skill (.codex/skills/database/SKILL.md) for new tables and extensions.
Follow the playwright-tests skill (.codex/skills/playwright-tests/SKILL.md) when writing or changing Playwright tests or their CI.
Follow the agents skill (.codex/skills/agents/SKILL.md) for any agent, chat, voice or in-app assistant work. When a part adds one, the plan names the skill's sections that apply and the model service it uses.
An extension outside its allowed list needs the owner's OK for this client. Ask the owner,
then write `- Postgres extension <name>: the owner allows it on <date> (<why>)` under
Architecture choices in `docs/product/CONSTITUTION.md`.

A live app answers both halves at adoption: ask only what the code cannot answer. Record the stack
the code already uses.

The owner approves the roles, architecture choices and defaults together in the prototype plan,
with `forge decision accept prototype-plan --by "<name>"`. No separate constitution or
architecture decision approval is needed. Fill any missing plan details before running accept again.
Existing accepted canvas, build and constitution approvals stay valid and are never asked again.
An existing app past sign-off without constitution approval gets the plan approval next, without
a canvas or demo steps, and with the personal-data question unless it declared made-up data only.
No new story starts until the owner approves the prototype plan. Existing stories, parts and fixes
continue. When `forge next` has a worktree cleanup step, finish cleanup first, then follow its
plan step. A review or cold read in an app with an
approved constitution checks work against its text; a conflict is a P1 finding or note. A change
to documents only keeps its light review, which holds only P0 findings.
A full review after sign-off holds work that goes against the Roles table and architecture choices.
The light review of a prototype fix holds only serious problems (P0).
