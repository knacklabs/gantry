# Close and release checks

Open this reference when you close or land an item, prepare a release or sign-off, or recover a failed check.

## Closing

Close refuses a branch with only Forge records if the scope names code or tests.
Run the work command that close shows, then commit the changes.

Git refuses commits that add an always-true test check and warns when a changed pytest test has no assertion.

In `forge.toml`, `cold_read_rounds` sets the cold-read limit and `task_review_rounds` sets the story part review limit. Each accepts 1 or 2 and defaults to 2. A fix gets one full review.

The owner can set `auto_more_round = true` in `forge.toml` (in a settings fix whose `--done` names `forge.toml`) to permit one more review round per item.
Close applies this policy only when all remaining blockers are lower required findings scored P1
with `Raise: Functional`. An open P0 always needs the owner at the stop. The setting is off by default.
Close reports when it applies the policy. The next worker turn
uses the permission even if it changes no reviewed file. Land starts the authorized round even
if local tests also fail, so the worker can address both problems.
All other choices still wait for the owner.

For a fix, close also runs its new or changed pytest Done-when tests on the code before the fix, in a temporary copy of the repo, and refuses a test that passes there; when the test cannot start there, close warns and the review judges it.

A person can ask you to skip the model review for a task or fix. Run `forge close <item> --no-review --by "<name>" --reason "<why>"` only when a person asks. Close adds the name and reason to the pull request. Close refuses if an earlier review blocked the item. Tests, CI, design checks and merge still run.

A fix gets one full code review and a story part gets up to two.
Ordinary open findings become named follow-ups at the round limit. After two reviews (two blocked
reviews for a fix), an open P0 or unmet approved requirement needs the owner's choice unless close
applies the policy above. Forge asks the owner to choose one more round, split or accept.
An open P1 `Test:` or `Simpler:` finding on a fix goes back to the worker after the first blocked
review. If it stays open after the second blocked review, Forge asks the owner. For a story part,
these findings need the owner's choice at the configured limit.
A fix created by splitting review or sign-off findings offers one more round or accept. Forge refuses another split.
Accept makes the open findings follow-ups in Known issues with the owner's reason.

From the second review round, close checks the previous round's findings and new P0s that
happen in normal use. The reviewer rechecks only open blocking findings from the previous round,
not already-fixed or settled findings, plus P0 regressions, unmet mandatory or plan checks, and new
blocking P1 `Simpler:` findings.
Forge records each new finding below P0 as a follow-up in the item's advice.
This rule applies only after a real blocked model review, never after a skipped review.
Fixes and story parts keep these follow-ups as advice in every later round.
It matches earlier findings by title and file. Must, Gate and blocking P1 `Simpler:` findings keep their usual rules.
A round-one fix that breaks the main path counts as a P0 (Harm 4 or more).
A `Case: rare` finding blocks only if the reviewer rates it P0 or it breaks a required rule.
A security hole or data loss that any user can reach is normal use. Reviewers and readers do not
raise questions that Review rules or recorded owner
decisions (`docs/decisions/`, `Decided:` or `Ruling:`) already settle.
A worker can decline a finding in a commit body with
`Declined: <title> (<file>): not worth the code - <reason>`, using its exact title and file.
An empty commit is fine. Close applies it even to a reused review and keeps it as a follow-up.
A P0 stays open. Later rounds receive the decline as settled.
Every `Not done:` finding blocks a fix, including one about builder details.
For a story task, `Not done` blocks only against a covered numbered owner-approved Done-when
item. Builder details, Notes and implementation guidance never block a story task as `Not done`.
Close applies the same boundary in every repo.

When you commit, the Git hook refuses new test skips without a reason. This includes `skip`,
`skipIf`, `xfail`, `test.skip` and skips that depend on an environment variable. Put the reason
in the skip call or use a nearby `# reason: ...` or `// reason: ...` comment.
New repos get these rules at setup. Existing repos get them on upgrade.

The owner can set added_work_min_gain to 3, 4 or 5 and always_block to a list of kinds in
forge.toml. Record the owner's settings in a fix whose `--done` names `forge.toml`. They apply after it merges, from the default
branch. `Adds work: <what>` marks a finding that asks for another check, retry, guard or flag.
An unfloored fix-now finding below the minimum, or with `F x H < 2 x C`, becomes a follow-up in
Known issues with its scores and reason. Harm 4 or more, Gain 5, Security, Data loss, Migration,
approved `Not done:` blockers, and every score floor still block. `Must: <kind>: <gap>` holds a
listed kind at any score, even for a rare case or in a light review. The worker cannot decline it.
Only the owner can accept it. Without these settings, new and existing repos keep today's bar.
An upgrade adds no setting. Plan reads and prototype sign-off keep today's bar.

## Preparing work and proof

Before building a fix, check its brief for the five-code-file limit, interface globs and any
recorded allowance; test files and files whose content is exactly what `forge sync` writes don't
count, so an upgrade fix needs no allowance. You may run `forge fix allow-large "<reason>"`
yourself, without asking the human, when the fix corrects one kind of problem in every place it
appears and changes no interface. Name that problem in the reason and record the allowance
before editing beyond the limit. Anything else needs the human's allowance or a story.
If the commit hook refuses a sixth code file, record the allowance in the fix folder during the open round.
The worker can then retry the commit with the same staged files.

Use `forge start` or `forge fix start` to start an independent fix from any work folder.
Either command starts the fix from the freshly fetched remote default branch.
For a follow-up that needs another item's commits, use `forge fix start --parent <branch> --kind <kind>`
with the local Forge work branch. Forge names the parent for review splits and sign-off repairs.
The follow-up's size and interface checks count only its own changes, including
after the underlying item lands. Close first tries a plain merge of the current default branch
without changing the checkout. If it is clean, close keeps the branch's commits and merges when
the pull request needs it. A clean merge needs no force-push. If the merge conflicts after the
underlying item lands, close replays only the follow-up's own commits from its recorded start
onto the current default branch and publishes with a lease. Work that the follow-up merged in
from the underlying item's unmerged branch is not its own and is not replayed. Close preserves
earlier merge edits, leaves unknown remote commits alone, and stops if the fix's own changes
conflict. Close names
`forge work <item>` to merge the default branch, then `forge close <item>`.
Otherwise it starts from the default branch and close keeps merging default updates.
Follow-up replay and merging default-branch updates before the underlying item lands need Git
2.38 or newer.

Mark generated files such as migration snapshots `linguist-generated` in `.gitattributes`, so
reviews show them only as counts of changed lines.
They count towards neither a part's size warning nor a fix's code-file limit.

Read the worker's final handoff and resolve its stated blockers before `forge close`.
Before close, the worker puts a `Proof list:` paragraph in its last commit message: each covered item has a numbered line `- <n>: <test> (<decision>)` (a fix uses `- Done when:`, and `- 1, 3:` covers two items), naming a pytest node ID or file, or a Vitest or Playwright file with an optional title in backticks, such as `path.test.ts::title` or `path.spec.ts::suite > title`; the decision is `reuse`, `extend <closest test>`, or `new; closest <test or none>; proves <outcome>`, and `check:` replaces the test only for an item that changes only settings, docs or tests.
Write no test results: close refuses an item with no test, a named test that is not on the branch, and a named pytest test that did not run, failed or was skipped. Name any other check with its result. Forge copies the list into the pull request and the review prompt. The first review checks the whole list, not a sample: Check every
entry against the code and its named proof, including every Done-when detail. Compare it with the
covered items so omitted entries cannot hide gaps; report every missing case in that one round,
even when a finding already blocks. Keep the whole list current; later reviews check repairs and
newly changed lines under the boundary above.
When a Done-when item's named proof is a pull request check that has not finished yet, do not
report it as `Not done` if the check is configured to run on the pull request. Close's checks
gate holds the merge until that check passes. A failed check or a proof with no check behind
it is still P1 `Not done`.
Test fixtures are plain text files, never archives or other binary files. Build an old repo for
an upgrade test in the test from a text fixture folder. Close refuses added binary files under
`tests/` before the review, naming the file to replace.
When every file a change touches is forge.toml, under `docs/` or `plans/`, a Markdown file or under
`.factory/`, close skips forge.toml's test command and says so; the review and every named check
still run.
When a worker round or close's merge changes the item's Forge pin, land and close say so in one
line and continue through uv under that release before reading its new settings.
Generated-conflict sync and the merge commit check use the new pin too, so the merge finishes
before the original land or close command continues.
The board and next use failed pull request checks only when they belong to that pull request's
current head, including branches that exist only on the remote or are ahead of the local branch.
Close and `forge next` warn when this item and another open branch add the same migration
number under a `migrations` folder. The warning names both items and the number. It does not
stop work or need a setting. Forge refreshes origin once and reads its branch snapshot without
a checkout. Completed items do not cause warnings, even when their branches remain on origin.

`forge close` checks changed module files for reads and writes through Prisma, SQLAlchemy
and raw SQL. If another module owns the table, close stops and names the file, line and
table. Use the owner's public service. For an exception, end the reported line with a
comment containing `forge-db-ignore: <reason>`. Replace `<reason>` with an explanation,
for example `-- forge-db-ignore: reconcile totals during the billing handover` in SQL.
The waiver covers only that line. An empty reason or a comment above the line does not count.
Close ignores untouched files.

New and newly adopted apps with supported module layouts get this check on their first
close. Existing apps get it with `forge upgrade`. Sync refreshes both hosts' guides.
Init copies the selected starter's foreign-key tests. Upgrade keeps the app's tests and schemas.

Close checks the tracked guide copies before review or CI waits when this branch changes
guides or their templates. If they differ from sync's output, run `forge sync` (`uv run --frozen forge sync`
in Forge's own checkout) in the folder close names, then commit the generated guides and run close again.
The check leaves other generated files in place.
If the trial merge conflicts or GitHub reports a conflict or a behind branch, close merges the
current default branch before tests or review. If only files `forge sync` writes
conflict, close takes the default branch's copies, runs sync and commits the merge. A conflict in
any other file stops close for the worker to resolve. While waiting for checks, close stops at once
if GitHub reports a conflicting pull request: GitHub runs no checks on it. Rerun close to bring
in the default branch. Land retries close once itself, including a conflict during its merge check
wait; if the merge needs a person, it stops with close's existing conflict next step.
If a network interruption hides the result of a pull request write, Forge reads GitHub before it
retries. If GitHub accepted the write, Forge uses it. If the read fails, Forge shows the missing
evidence and the command to resume. For other refusals, follow the action in the message.
Close and CI rerun pytest files once only after a test-body timeout or loss of a test process.
An assertion, setup, teardown or collection failure stops the run without a retry. After process loss,
the retry includes unfinished tests. A second failure still stops the run. A failure without
named test files still stops the run. If the retry passes, the report names the flaky files.

## Tests during close

In local mode, close's tests and review run at the same time. In CI mode, close runs its review
first, saves it, and pushes once. It then waits for the pull request checks. A red test or a P0/P1 finding still
stops the round. When the
local test command fails, its test report ends with all failed pytest files and test names,
including setup, teardown and collection errors, and the full test log path.
Close keeps the output for the worker: run
`forge work <item>`, whose brief carries it; `forge land` runs that fix round itself.
In CI mode, close leaves test execution to the pull request's `tests` check. In local mode, close
runs `fast_test` when set. Otherwise it uses the shipped pytest picker for changed tests
and tests importing changed Python modules, Vitest's `--changed <base>`, or Jest's
`--changedSince <base>` (including `__tests__` files). The pull request's CI runs the related
tests; the nightly full run covers the rest.
Docs and brand-asset changes get the light review, which blocks only on P0 findings.
Close and the generated `forge.yml` skip the test command when every changed path is Markdown
(case-insensitive), or under `docs/`, `plans/`, `.factory/` or `.forge/`. They compare against the
base with the same rule as the part-size check. No setting is needed. The required `tests` check
passes and says `docs only: tests skipped`. Images and fonts also count as assets, wherever they
live. Files marked `linguist-generated` and docs or assets referenced by tests keep the full
review and tests. Forge resolves literal paths from the repository or test file's folder on
both sides of the change, including literal path joins, `__tests__/` files and shared
`conftest.py` fixtures.
CI checks this once before the tests job and skips that job for a docs-only change.
A test named for a must-prove plan note runs even when the change only updates documentation.
One code file runs tests as usual. Bare `forge test` still runs.
For other changes, the generated `forge.yml` runs one `tests` job with `forge test --change`.
When the workflow generator or either generated workflow changes, the shipped pytest picker
includes tests that read either workflow, even with `test_select = "small"`.

## Full runs for releases and sign-off

For starter browser tests and [parallel test groups](slow-ci-reference.md#parallel-test-groups), see Slow CI.
With one group, the required `tests` job also checks for docs-only changes, without extra gate jobs.
Init writes `groups = 1` for new and adopted repos. An upgrade adds no `groups` setting, so an
existing repo with a direct pytest command and pytest-split keeps its six groups. Each group then
runs its share of the related tests through `forge test --change`. The required `tests` check passes
only when every job passes; branch protection keeps the same `tests` check.
A full run covers only `forge.toml`'s `test` command; if the repo's whole suite runs elsewhere, point that setting at it in a settings fix whose `--done` names `forge.toml`.
Set `full_suite_workflow = "nightly.yml"` in a settings fix whose `--done` names `forge.toml` (and runs `forge sync` to commit the generated workflow) to omit Forge's full-suite jobs.
The repo's workflow must support `workflow_dispatch`. Start its full run with `gh workflow run nightly.yml --ref <default>`.
That workflow must post `forge-full-suite` on the default branch commit after its run, with `state` set to `success` or `failure`:
`gh api --method POST "repos/$GITHUB_REPOSITORY/statuses/$GITHUB_SHA" -f context=forge-full-suite -f "state=$state"`.
Give the status job `permissions: {statuses: write}` and set `GH_TOKEN: ${{ github.token }}` in the posting step's `env`.
In CI mode without this setting, `forge.yml` runs `forge test --full` at 03:00 UTC on the default branch and supports
`workflow_dispatch`. At 03:30 UTC, Forge checks for that night's run and starts it if it is missing.
The board shows the overdue run, the confirmed run link, or the step to take in GitHub Actions.
New and adopted repos get this at setup. Existing repos get it on upgrade and sync.
After the last product merge for a release or sign-off, start the full run
at once with `gh workflow run forge.yml --ref <default>` when full-run proof is required.
Prepare the release or sign-off notes while it runs, then follow that same run with
`gh run watch <run-id> --exit-status`; do not wait for the nightly run or the tag push.
Local mode has no scheduled job; after the last product merge for a release or sign-off,
start `forge test --full` at once in the main checkout when full-run proof is required.
Prepare notes while it runs and wait for that same command to finish. For the daily run outside
a release or sign-off, run it when `forge next` says it is due and the machine is quiet.
A release tag must point to a commit in the default branch's first-parent history.
That exact commit needs a passing full run. Later merges can continue while the run finishes.
Client sign-off can reuse a green full run
within the latest ten default-branch commits when only exact `forge sync` output or records
under `.factory/`, `plans/` or `docs/decisions/` changed on the default branch.
App, test or lock-file changes on the default branch need a fresh full run.
An app repair on the sign-off branch can use the default branch's green run.
A failed latest full run still blocks.
Earlier clients need no migration, and accepted sign-off records stay valid. Everyday merges do
not wait for a full run.
In Forge's own repository, follow the "Releasing Forge" section of `docs/guide.md` for the daily cut, Linux full run and release notes check.
A failed scheduled or manual full run appears in `forge next` with its failed test names.
Any Forge fix that merges while the latest full test result is a failure starts a
new full run on the default branch. New repos get this at setup. Existing repos
get it on upgrade and sync.
The required `forge-pr-check` fails a pull request from a branch Forge did not start.
GitHub starts using the trusted review workflow after it reaches the default branch. It runs after the pull request
workflow finishes, including after a maintainer approves a fork run. It reads the exact pull
request commit and runs only the default branch's code.
If GitHub blocks the old review before the upgrade merges, a repository administrator can use
an Actions event policy for `.github/workflows/forge.yml` to allow `pull_request_target` for
trusted actors during the upgrade. Restore the default policy after the upgrade merges.
Before the first committed review, this check stays pending. A stale or blocked review still
fails.
Redo the change with `forge fix start "<why>" --done "<done when>" --kind <kind>` and copy the commits there.
Forge's generated `forge/*` branches and doctor's dated `fix/forge-files-*` branches still use
the normal check for a Forge record and a current review.
Each change runs its related tests, lint and type checks once. Close runs the full related-test
selection, even when it covers more than a third of the Python test files. Shared test inputs
select every test.
Bare `forge test` keeps worker runs bounded: when the pytest selection would cover more than
a third of the Python test files, it runs only the part's Tests column or the fix's touched test
files, plus `always_test`, and says "The nightly full run covers the rest." With no named tests
it runs only `always_test`. With the default `test_select = "related"`, an explicit
`forge test --pytest <base>` keeps the full related selection.

## Test selection and check retries

For the small pytest selection and its limits, see [Slow CI](slow-ci-reference.md).
For fast test commands and always-run pytest files, see [Slow CI](slow-ci-reference.md).
For pytest repos, set `fast_test` to `forge test --pytest {base}` in a settings fix whose `--done` names `forge.toml`. Forge's own repo uses this
shipped picker too. It selects only changed test files and tests importing or naming a changed
Python module by its dotted name or file path, such as `shop.prices` or `src/shop/prices.py`,
including package-relative imports. Filenames and references to changed non-Python inputs
do not select tests. After the run it names each changed Python file that no test names. Tests
that run the program from outside miss it locally; the nightly full run covers it. It supports
root packages and the `src/` layout, and pytest's
`test_*.py` and `*_test.py` filenames. It excludes unrelated tests even when the full command names them explicitly. It keeps
the full `test` command's setup and options, caps pytest-xdist at the machine's test budget even
when pytest configuration supplies the worker count, and runs the
full command when `conftest.py`, requirements or lock files change, except for bare `forge test`'s
worker bound above.
For `pyproject.toml`, every change triggers the full command unless all changed lines are
known-harmless: `project.version` and `project.description`, or Hatch's packaged-file
`include`, `exclude` and `force-include` settings under `tool.hatch.build` and its `wheel`
or `sdist` targets. Multiline values are supported. Unknown sections, unsupported layouts,
comments outside safe values and mixed safe/unsafe edits run the full command.
Forge's commands and generated tests job set `UV_FROZEN=1`, so uv consumes the recorded
lockfile without rewriting it, including in older worktrees. If you wrap a Forge command in
`uv run`, use `uv run --frozen`: the outer uv starts before Forge can set its environment.
Update dependency locks deliberately before testing changed dependencies.
For `uv.lock`, `poetry.lock`, `Pipfile.lock` and `package-lock.json`, a change only to
the repo's own package version selects related tests instead. Forge identifies the
root package from the adjacent manifest and its local source; dependency versions,
hashes and other lock data still trigger the full run. Missing or unrecognized lock
data also triggers the full run.
Upgrade never rewrites `test` or `fast_test` settings. Doctor reports an old
`python -m forge.fasttest` setting with its one-line replacement. Forge needs no installation
in the project: it loads a temporary pytest hook to exclude unrelated files, including on pytest
before 8.2. Test launchers must preserve `PYTHONPATH`, forward pytest arguments and expose xdist
options in the command or pytest configuration.
Workers run tests only through bare `forge test`. It runs `fast_test`, or `test` when none is
set (using pytest selection when supported), with `{base}` as the merge base with
`origin/<default branch>`, in the same fair machine-wide test lane as close.
On Windows, this run skips separate Playwright or Cypress steps, directly or through one package
script. A combined script, a script with a pre or post script, and a step that reaches the
browser runner through another file still run. Pull request checks, close and full runs keep
their configured browser steps.
It prints the report close keeps and always runs, including docs-only and
uncommitted changes. If the remote default branch is missing it says to fetch it; if forge.toml
names no test command it says so and exits successfully. In a sample-data prototype, it says
tests are off until client sign-off. After sign-off, ask the coordinator to set
`sample_data = false` in `forge.toml` in a settings fix whose `--done` names `forge.toml` to turn tests on. A missing setting also leaves tests on,
regardless of an earlier sign-off's `sample_data: true`. Forge sets `PYTEST_XDIST_AUTO_NUM_WORKERS`
and `FORGE_TEST_CPUS` to the run's allocation from the shared process budget. On laptops, a worker's session
requests at most two processes, so its own `pytest -n auto` also stays at two. GitHub Actions workers use
all available runner cores. A fixed `-n` in
its test command is capped with `--maxprocesses`, also outside a worker session.
The Test selection line shows pytest's actual worker count, including serial commands and lower
configured counts. Linux GitHub Actions logs also show `nproc`. GitHub Actions uses all available cores;
laptops keep the agent share and the reserve for local runner jobs.
Direct Vitest and Jest commands use the same budget through `--maxWorkers`.
This includes `npx` (with optional `--no-install`) and `npm exec`, `pnpm exec` or `yarn exec`.
Forge caps explicit `--maxWorkers` values to the run's allocation, including percentage values.
Lower caps and Jest's serial options `--runInBand` and `-i` stay as written.
Forge does not change npm, pnpm or yarn scripts to set their worker budget.
It keeps existing `NODE_OPTIONS` and adds a Node preload that caps the actual runner's arguments,
so package scripts keep their lifecycle hooks and share the same process budget.
Each run copies the installed preload helper to its own temporary folder, so replacement
workers can still load it if an upgrade removes the installation during the run.
Those scripts can read `FORGE_TEST_CPUS`. If the test command runs Vitest through a script
with Vitest projects, pass `--maxWorkers=${FORGE_TEST_CPUS:-2}` on the command line,
for example `npm test -- --maxWorkers=${FORGE_TEST_CPUS:-2}`, instead of setting the cap
in the Vitest config. A config cap can leave projects with different `maxWorkers` but the
same `sequence.groupOrder`, which Vitest refuses. Other runners stay as written.
Direct `forge test --pytest <base>` runs join the test lane and obey its memory floor and budget.
A picker inside close or bare `forge test` shares that run's single lane entry.
`pytest -n auto` honours
the first; other runners may read the second. The lane stays taken until the test command ends,
even if Forge is killed. `forge stop <item>` ends a running test or removes a waiting one.
When `forge close` stops on a finding, open the line it cites, and the code that line calls,
before anything else. The review's "What counts" list is the boundary, and the bar decides
inside it: every finding at the bar (Proposed "fix now" or "fix this round") gets a fix round with
`forge work <item>`, whatever its priority, unless close waits for the owner's choice or a decline
makes it a follow-up. A finding below the bar holds only when it names a required `Must:` kind
or this item's own Done-when. Close lists other findings in the pull request as follow-ups or
lived with. Harm 4 or 5, or Gain 5 stops the work.
Otherwise, Gain 4, or Gain 3 with Harm 3, holds the work only with Work 1 or 2. Every other
Gain 3 or 4 finding becomes a follow-up fix, even at Work 1 or 2 when Gain is 3 and Harm is 1 or 2.
Gain 1 or 2 is lived with. Never re-score a finding to change its
outcome.

A coordinator cannot dismiss a P0 or required finding. The owner decides those cases.
For other findings, the coordinator needs `file:line` proof.
Dismiss only a finding outside the boundary or factually wrong, with
`forge close <item> --dismiss <n> --because "<file:line> <why>"`, where the why names the Leave
out line it falls under or the Raise line it lacks, or the file:line is the code that disproves it.
Use the number of an open finding in the item's saved review. Close checks the number and
evidence before tests or review, then prints the number and title of each dismissal it records.
A finding keeps its number when a later review lists it again, even if other findings move or drop out.
A repair review can omit an earlier finding without refusing the request.
Close fetches the default branch but merges it in only for a trial-merge clash, or when GitHub
reports the pull request conflicting or behind under its up-to-date rule. Unrelated main changes
add no merge. Close checks GitHub's clash state at every look, even with green checks; a clash
stops a hand-run close and says to run close again. An UNKNOWN answer keeps it waiting.
When close merges the latest default branch, an earlier clean review covers a clean merge;
only conflict repairs and later worker edits need review. The usual tests run on the merged code.
An unchanged branch diff keeps the last review and its dismissals, including `--dismiss` given in that close command.
After a CI failure, close can reuse a clean review if the repair changes only test files,
GitHub workflow files, or the root README, CONTRIBUTING or CHANGELOG Markdown files.
Close reports the reuse in its output and in **How it went** in the pull request.
The repaired commit still needs green checks. Changes to product code need a new review.
Before reusing serious findings, close also checks the reviewed files and contract against the
current head. A repair brought in from the default branch needs a new review, even if the branch
diff stayed the same. Land uses the same check through close.
Close reconciles remote branch work before a new review. It saves the review, pushes once,
and opens or updates the pull request with the final review block. Ready still needs a clean
review and green checks on the final pushed head. After `forge fix amend`, close also updates
the pull request's Done when line. Use `--append "<text>"` to add text with a space between
the old and new text. `--done "<done when>"` replaces the whole Done-when. Both options show
the old and new text before writing, and need `--because "<why>"`. Close reads the amended
Done-when, but after an earlier review it reviews only changes made since that review. An amend
with no new commit does not recheck existing code against the new text, and an earlier finding
that quotes the old Done-when can still block. Apply the dismissal rule above.
If another machine moves the remote branch during review, close stops before publication.
Run close again to reconcile that work, review and test it before Ready.
A follow-up replay also waits until the saved review for its one leased push. An interrupted
review keeps the replay locally for the next close; a refused lease restores the original commits.
Land runs work first for a fix with only its start and state records, including after amend.
A fix that changes only `.factory/` and spotted records against the default branch cannot merge.
Close and land say the build round did not finish and give `forge work <fix>` as the next step.
The refusal lists untracked files in the worktree. Code and documentation fixes can still merge.
Upgrade close leaves the repo's local git hooks alone,
including when it regenerates conflicted Forge files with the newly pinned release.
If conflicted-merge handling fails, close aborts the merge and reports the error before retrying.
After upgrading, run `forge sync` to receive
the tests workflow's quick pass: it reuses the latest completed attempt for the same code across
Forge record commits under `.factory/` or `plans/spotted/`, including record-only merges.
Other files under `plans/` do not qualify for this quick pass. Close waits for earlier same-code retries before pushing
records. With no pull request or no active test run, close publishes its records first;
the normal final check gate still runs after push and pull request creation.
The pull request workflow reads the branch's last 30 runs in one request and shares
the result with its test groups. A newer attempt's result takes precedence even when GitHub
keeps its original run identifier.
Any change outside those records runs the suite on the pull request merged into its current base.
Cancelled runs, runs that failed to start and missing finished results also run the suite. Reuse
requires each parent to include the current base; a parent pull request run must have tested that
same base. A changed base or missing proof runs the suite again.

For a new screen review in a CI-test client with the managed screenshot upload and required
`tests` check, close publishes the review commit and waits for that workflow's tests before review.
Each passing test group that writes render screenshots uploads `.forge/screens/*.png` as
`forge-screens-<pr>-<head>-<base>-<attempt>-<group>`. The pull request event supplies the number,
head and base. The workflow run supplies the attempt. A group that reuses previous test proof
uploads nothing. Close uses screenshots from the successful test run and attempt for the pull
request's current head and base. If those screenshots are missing or expired, review goes ahead.
The final gate still requires all checks and review to pass.

Other workflows can use the same rule. Init and `forge sync` ship `.forge/records-only`.
After checkout, add this one step: `- {id: forge-records, uses: ./.forge/records-only}`.
Give the job `contents: read` and `actions: read` permissions, and fetch the full history.
The runner needs Python, Bash and the GitHub CLI, as GitHub-hosted runners provide.
Add the condition below to each later step that can skip the records commit:

```yaml
permissions:
  contents: read
  actions: read
steps:
  - uses: actions/checkout@v7
    with:
      fetch-depth: 0
  - {id: forge-records, uses: ./.forge/records-only}
  - if: steps.forge-records.outputs.records_only != 'true'
    run: your-build-command
```

The output is `records_only=true` only for a push or pull request with a successful, finished run
of this workflow on the same code and, for a pull request, the same base. Forge records under
`.factory/` and `plans/spotted/` records, including record-only merges, can reuse that result. The
latest completed attempt wins; a newer attempt still running makes the suite run. A failed result writes `false` and exits
with an error so the job keeps the failure. A cancelled run, a run that failed to start, or no
finished result writes `false` and lets later steps run.
GitHub retries run the tests again. For pull requests, the parent must include the current base
and its run must cover that base. Each job that uses the step skips only its guarded steps.

When `forge land` stops after its one fix round or on a check it cannot fix, judge
them the same way: dismiss with evidence, or `forge work <item>`, then `forge land <item>` again.
A failed CI job gets one retry per pushed head only for runner loss, cancellation or timeout.
An assertion failure needs a repair. Forge's review check follows review recovery, never this retry.
Close retries the selected reviewer after temporary capacity or connection failures. Unreadable
review replies still control fallback and `review_backup`. If the selected reviewer's retries
run out, the review stays pending.
If GitHub takes time to start the retry, Forge waits for the same attempt on resume. If the last
attempt also ends in a confirmed interruption, Forge waits for fresh checks on the same revision.
Run `forge land <item>` or `forge close <item>` as shown. Forge reuses saved review and test results
for the same revision and starts a fix round only when the evidence calls for a repair.
