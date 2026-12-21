# Settings and command recipes

Use the [coordinator guide](SKILL.md) for the main flow.
In a prototype repo, `--kind <kind>` means `--kind ui`, `--kind backend`, or `--kind mechanical`.

## Choose a command for the work

| The human says | Run |
|---|---|
| "Ask Codex, Claude or Gemini" | `forge ask "<question>" [--model <model>] [--effort <level>] [--new]` continues the last conversation in the same checkout and model family. Use `--new` or switch model families to start fresh. Every ask is read-only and runs immediately on demand without joining the worker queue. |
| "Read the plan cold by hand" | `forge read <KEY>`; a started story is read and updated by the runner. Use `forge read <slug>` for a spec or decision |
| "I've amended a plan" | Commit the story plan and record for the runner. For a spec or decision, use `forge read <slug>` |
| "Name this fix" | `forge fix start "<why>" --done "<done when>" --kind <kind> --slug <name>` |
| "Change this fix's Done-when" | `forge fix amend <fix> --done "<done when>" --because "<why>"` |
| "Add to this fix's Done-when" | `forge fix amend <fix> --append "<text>" --because "<why>"` |
| "This fix is too big" | `forge story new <KEY> --from-fix <fix>` |
| "Make it a story" (a fix) | Add the key to the fix's roadmap and commit it, then `forge story new <KEY> --from-fix <fix>` |
| "Make it a fix" or "Just fix it" (a plan with no merged part) | `forge fix start "<its Problem>" --done "<its first Done-when>" --kind <kind>`, then `forge story drop <KEY> --because "Moved to the fix <fix>"` |
| "Stop the remaining parts" (even after a part merges) | `forge story drop <KEY> --because "<reason>"` keeps merged work, closes open part pull requests, frees their files and blocks starts and restarts. |
| "Do it later" (a fix) | `forge fix drop <fix> --because "The owner wants it later"`, then `forge start "Do this later: <its why> (kept on fix <fix>)"`. `fix drop --undo` brings it back |
| "Do it later" (a story) | `forge story drop <KEY> --later`. This keeps the branches, closes open pull requests and pauses the story's parts |
| "Bring it back" (a held or dropped story) | `forge story drop <KEY> --undo` restores the plan, approval and started parts, and reopens pull requests Forge closed. Finish other work using their files first. For old drops, Forge lists pull requests to reopen by hand. |
| "Do it now" (an idea-list entry) | Use the owner’s new words and the idea without its deferral, as in `forge start "Do it now: add dark mode"`. Remove the entry from the main checkout while it waits, or from the new item’s branch once it starts. |
| "Remove this feature" or "We do not need X any more" (in a client app) | `forge start "Remove the <feature> feature"`; the removal is the part's work |
| "Let this fix go over the limit" | `forge fix allow-large "<reason>"` |
| "Run one build round" | `forge work <item>` when land prints it as the next step or a person asks for one round |
| "Choose a builder for one item" | Add `--tool claude`, `--tool codex` or `--tool antigravity` to `forge work <item>`, `forge land <item>`, `forge task start <KEY>/<TASK>` or `forge fix start` |
| "Tell the worker this round" | Resume with `forge land <item> --note "<text>"`. For one round, use `forge work <item> --note "<text>"` |
| "Ask about this code" | For a read across many files, hand the question to the session's `explorer` subagent role. Do a small lookup yourself. |
| "Close it" or "Is it ready?" | Use `forge next` to check readiness. Run `forge close <item>` for an explicit manual close or when a stop gives that step |
| "What were the review findings?" | In the item checkout, `forge close <item> --show` reads the full latest saved review and all finding states without running close. |
| "A person asks to skip the model review" | For a task or fix, run `forge close <item> --no-review --by "<name>" --reason "<why>"` only when a person asks |
| "Land it" | Let the runner move the work to merge. Run `forge land <item>` by hand when the runner cannot continue and the stop gives that step |
| "Land everything that's ready" | `forge land --all`, run in the background; never a hand-made merge lane |
| "Let the agent merge" | The owner runs `forge merge enable` in a terminal outside Claude Code or Codex; never you |
| "Release this version" | Run `forge release <tag>` only on the owner's explicit release instruction, when the default branch's `forge.toml` sets `release_branch` |
| "Is it worth building?" | `forge spec payback --build-days <days> --day-rate <rate>` plus a value group |
| "Save this spec" | `forge spec save <slug>` |
| "The spec is confirmed" | `forge spec confirm <slug> --by "<name>"` |
| "Record the check-back result" | In a fix: `forge spec measure <slug> --result "<result>"` |
| "Record a decision" | `forge decision new <slug>` |
| "The decision is accepted" | `forge decision accept <slug> --by "<name>"` |
| "What does the client still need to decide?" | `forge decision open` |
| "Record the client's answers" | In a fix: `forge decision answer --from <file> --by "<name>"` |
| "Add it to the roadmap" | `forge roadmap add <spec>` |
| "The new spec replaces this roadmap item" | In a fix: `forge roadmap retire <KEY> --by <spec>` |
| "Change a finished story's outcome" | On an existing work branch: `forge story done <KEY> "<outcome>"` |

## Set up or repair Forge

At setup, show the user the exact Host access block from `forge init` or `forge doctor`.

| The human says | Run |
|---|---|
| "Is my setup healthy?" or "Fix my setup" | `forge doctor`, then `forge doctor --fix` for what it can repair. On the default branch, repairs to Forge's files need a clean checkout at `origin/<default>` and use a dated fix `forge-files-<YYYYMMDD-HHMM>`: `forge close <name>`, then merge it like any other. An existing `fix/forge-files-*` branch with no merged or closed pull request blocks another repair, record or not; follow doctor's finish-or-remove step. Finished-work cleanup skips only the open doctor fix. If a repair already used this minute's name, run `forge doctor --fix` in the next minute. A file it holds back as changed by hand: move that change out of the file, then `forge doctor --fix` again. In AGENTS.md, only hand edits inside the `forge:begin` and `forge:end` lines hold the file; your rules outside them stay as written when doctor refreshes Forge's block |
| "Set up a new repo" | Before `forge init`, answer "Does this repo run GitHub Actions?" from the repo's settings: `gh api repos/{owner}/{repo}/actions/permissions` gives `enabled`. Ask the human only if the settings do not answer it. Pass `--actions yes` or `--actions no`; yes uses CI checks, while no selects laptop tests with `checks = []`. Then use `forge init --starter` for a new React app, `forge init --starter python` for a new app whose owner asks for a Python backend, or `forge init` for another stack. Propose a `fast_test` as in step 9 of [Adopt a live app](adopt-reference.md) |

In Husky repos, `npm install` can rebuild `.husky/_` without removing Forge's checks.
The team's commands run first in a child shell; successful `exit` or `exec` cannot skip
Forge, both pre-push checks receive Git's input, and a team hook failure still blocks Git.

## Change tests, tools or reviewers

After a tool change takes effect, run `forge doctor`.
Show the user the exact Host access block from that run.

| The human says | Run |
|---|---|
| "Change the test command" | Ask, then start a settings fix with `--done` naming `forge.toml` (never its `merge` setting) |
| "Use fewer cold-read or task-review rounds" | Ask the owner which limit to change; then start a settings fix with `--done` naming `forge.toml` to set `cold_read_rounds` or `task_review_rounds` to `1` |
| "Run everything in Claude" | Ask, then start a settings fix with `--done` naming `forge.toml` to set `tools = "claude"`, `workers = "claude"`, and run `forge sync` |
| "Run everything in Codex" | Ask, then start a settings fix with `--done` naming `forge.toml` to set `tools = "codex"`, `workers = "codex"`, and run `forge sync` |
| "Build with Antigravity" | Ask, then start a settings fix with `--done` naming `forge.toml` to set `workers = "antigravity"`. Install Antigravity CLI 1.5.12 or newer and run `agy` to sign in. |
| "Use both" | Ask, then start a settings fix with `--done` naming `forge.toml` to set `tools = "both"` |
| "Change who builds just for me" | Edit `forge.local.toml` beside `forge.toml` in the main checkout. Git ignores it. Every worktree of that clone uses it. |
| "Close takes too long running every test" | In a local-test repo, ask, then start a settings fix with `--done` naming `forge.toml` to set `fast_test`, a command close runs instead of `test`, with `{base}` replaced by the merge base with the default branch (for example `npx vitest run --changed {base}` plus the app's lint command, such as `oxlint` or `eslint`). In a CI-test repo, its pull request check runs the tests that import the changed source files, not only the changed test files (see step 9 of [Adopt a live app](adopt-reference.md)); the nightly full run covers the rest. For browser tests, parallel groups and small pytest selections, see [Slow CI](slow-ci-reference.md) |
| "Change who reviews or cold reads just for me" | Set `reviews` to `codex`, `claude` or `antigravity` in that clone's `forge.local.toml`. Choose a family that did not build the change or write the plan. |
| "Turn an SSH build box on or off just for me" | Set `boxes` to `ssh` or `off` in that clone's `forge.local.toml`. |
| "Choose a reviewer for this task or fix" | Run `forge close <item> --reviewer <family>`. Forge saves the choice for this item. |
| "Upgrade Forge" | Ask which release, then `forge upgrade <release>`. See [Upgrade Forge](SKILL.md#upgrade-forge). |

## Merges and settings

The default branch starts no test run automatically after a merge. Pull requests keep their tests,
and the nightly full run covers the default branch. A full run started by hand for a release or
sign-off stays available. A scheduled run tests its checked-out commit even if the default branch
moved while it waited for a runner. Laptop-test repos keep their full runs.
The newest finished full run on the default branch, scheduled or started by hand, of
`full_suite_workflow`, or `forge.yml` when unset, decides whether
merges stop. If its conclusion is failure, `forge merge` refuses a story part, says to hold it,
and names the run and the repair step on a `Next:` line. Merge the repair fix that `forge next`
shows. Forge starts the full suite on the default branch after that fix merges. A green full run
clears the hold without a wait for the next scheduled run. A queued, running or cancelled run does
not clear it. Fixes can still merge so the repair can reach the default branch. A green result or
no finished full run does not stop merges. When a person merges, land holds the story part with
the same repair advice. `forge land <part>` exits 1 at the hold, and `forge land --all` lists the
held part under Needs you. The hold in `forge merge` or `forge land` starts the background runner if
none is running. The runner waits on a held part instead of stopping for you: when a newer full run
passes, it continues the part to its normal merge step, or to the ready-to-merge handoff when a
person merges. It leaves a part in close to a running `forge land --all` until that run ends.
Forge cannot stop a merge on GitHub.

If the default branch moved after close, `forge merge` combines it with the reviewed branch
when a direct merge needs fresh tests. It keeps the existing review.
For repos with laptop tests, it runs `fast_test`, or `test` when none is set, in the one test lane with `{base}` as the
pull request's checked head. This selects tests for incoming default-branch changes instead of
the pull request's own files, on the combined code. It merges only after those tests pass. A failure names the failed tests
and gives `forge work <item>` as the next step. With no
default-branch move, merge runs no extra tests.
Forge pushes the combined change after laptop tests pass and waits for any required GitHub checks.
In repos whose tests run in pull request CI, close already leaves the laptop tests to CI.
With `test_select = "small"`, the pytest picker runs a smaller set for close and pull requests; see [Slow CI](slow-ci-reference.md) for its selection rules.
The full suite still follows the repo's `test_place`. Forge's own full run records a test map
for each release. Client repos keep their test selection.
When `test_place` is `ci` and a required check runs app tests, merge also leaves the tests to CI.
Forge can reuse passing checks on the original head for any runner when the changes combine
cleanly and incoming files leave the item's files and shared inputs, such as manifests,
lockfiles, test setup and CI workflows, alone. A single pytest command with no `fast_test`
or with Forge's pytest picker also checks for changes to related tests and Python files
those tests name.
For other catch-ups, or when GitHub requires the branch to be up to date, Forge publishes the
combined change and waits for checks on that head. If the default branch moves again,
Forge checks the new tip before merging.
The wait uses the combined branch's test setting and required check names.
A retry waits for the same saved head's checks, with those same check names.
In CI-test repos, `forge test --change` selects the pull request's own source changes
(`base...HEAD`) plus test files that merges from the default branch added or changed.
The one-group rule counts only the pull request's own changes. Local-test repos keep
all incoming changes in test selection and keep all groups after a merge.
Repos whose tests run only on the laptop keep their local runs. The `forge-pr-check`
check reviews the change and runs no app tests, so that check alone does not replace the local retest.
The nightly full run on the default branch covers the rest. With no retest, the usual CI wait applies.
Before the retest, Forge refuses uncommitted changes and names their files. After tests and
checks, Forge fetches the default branch again. If it moved again, Forge checks the new
commits against the item's changed files and applies the same merge rules. After five further moves,
Forge stops and gives `forge merge <item>` as the next step.

Forge leaves a pull request that changes its own merge setting to the repo owner. It compares
the item's merge base with its head, so an older branch can merge after the owner enables agent
merges. An already-merged pull request skips that check when tidying. Cleanup removes unchanged
generated git hook shims and Husky's ignored rebuilt hooks; uncommitted work and later local
commits keep the worktree in place. When another program holds the worktree open, the merge still
finishes and keeps the local branch; close that program, then delete the folder the merge names.

When `forge merge` merges a story's last task, the same squash merge records the story as done.
Give `forge merge <KEY>/<TASK> --outcome "<outcome>"` to name what it achieved; without it Forge
uses the story's title. The board and `forge next` read that record from git, so no outcome fix,
extra pull request, review or CI run is needed. Stories already marked done keep their outcome.
Use `forge story done` only to correct an outcome later, on an existing work branch that carries
the correction through its own pull request; the command opens no branch or pull request.
When next says a remotely merged story needs its outcome, fetch origin before recording it.

The human never edits `forge.toml`; you keep it. When a setting must change, ask first with
options, then start a settings fix whose `--done` names `forge.toml`:
`forge fix start "<why>" --done "<done when naming forge.toml>" --kind mechanical`. The background runner builds,
checks and merges it, and its worker edits only the named settings in `forge.toml`.
Close refuses a settings change in `forge.toml` unless this item's Done-when names the file.
It leaves the settings and branch change intact, so `forge land` also stops before merging.
For a fix, run `forge fix amend <item> --done "<done when naming forge.toml>" --because "<why>"`.
For a task part, name `forge.toml` in the plan's covered Done-when details in the task checkout
and commit the plan there. These details do not change the approved numbered result.
Then run `forge close <item>` again. A version-pin-only difference still passes.
Initial adoption keeps its new settings until its first pull request merges.
The worker brief permits edits to `forge.toml` when the fix's Done-when or the story part's
covered Done-when, including its details, names the file.

Use `[models.build.antigravity]`, `[models.fix.antigravity]` or `[models.lite.antigravity]`
(in a settings fix whose `--done` names `forge.toml`, or in `forge.local.toml`) to name a model and effort. Forge uses the account's default model when the entry is absent.
Gemini 4 Neon uses `gemini-4-neon` and needs a plan above Free and Plus. Repair rounds resume
on the same machine and raise effort after a failed check or blocking finding. Forge installs
its command guard and skills path in a separate profile for each worktree. Sign in with Google,
a Gemini API key or Vertex AI.

A developer's own `tools`, `workers`, `reviews`, `boxes` and `[models.<kind>]` choices go in the git-ignored
`forge.local.toml` instead, which you edit directly when they ask; Forge refuses any other key there.
When Forge picks a plan reviewer, an explicit `reviews` choice takes priority over `tools`,
the coordinator's tool and the previous reader. Set `reviews` in `forge.toml` or override it
for this clone in `forge.local.toml`. Follow the reviewer Forge names.
For code review on a single task or fix, run `forge close <item> --reviewer <family>` with
`claude`, `codex` or `antigravity`. Choose an installed family that did not build any round
of the item. The command choice takes priority over the saved item choice, then Forge uses the
clone and repository settings and defaults. A valid choice stays with the item until you
choose another. Forge uses it when another model review is needed, including in the background.
If no third unbuilt family is installed and signed in (or all three families built the item), Forge selects an installed family that did not build the latest round. If a third family is installed and signed in but unavailable (for example out of quota), run `forge close <item> --reviewer <non-latest-family> --reason "<why>"` to let a non-latest builder review the new round; Forge still refuses the latest round's builder. If merge needs a new review, Forge uses the family that reviewed at close.
Use the option separately from `--show`, `--no-review` and `--resolve`.

### Review routing and retries

With both tools, Codex reviews work built by Claude or Antigravity. Codex-built work keeps its Codex
review until Claude passes the recorded cases. Forge keeps configured review models and stops if
the selected tool is missing. A one-tool repo uses its own tool.
With both tools, the first cold reader comes from a different family than the session that runs the
read. That reader stays for repairs while installed.
If the configured reviewer built any round, manual close asks the owner to choose a different
family. Background close tries a signed-in reviewer who did not build any round. It keeps the
saved choice and stops with a next step if no independent reviewer is available.
An explicit cold reader must differ from the plan author. Run `forge doctor --fix` if Forge needs
the selected reader's SDK.
Antigravity code reviews use `[models.review.antigravity]`, or `[models.light_review.antigravity]`
for light reviews. If you leave either model or effort unset, Antigravity uses its own default.
Client sign-off reviews use Codex or Claude.
New repos pin Claude reviews to `claude-sonnet-5-5` at high effort. Existing repos keep their
review entries. Forge uses `claude-sonnet-5-5` at high effort when no Claude review entry applies.
Open work folders follow that change after Forge sees it on the default branch, unless they set their own review family.
See [what a read-only turn gets](https://github.com/vrknetha/symphony-forge/blob/main/docs/guide.md#what-a-read-only-turn-gets)
for Antigravity's shell access and how Forge handles a blocked tool.
For a local Antigravity build, `forge task start` checks the new work folder and gives its
sign-in step if needed.

An `After merge:` finding is a post-merge check: it does not block the merge, stays listed under
`Pending after merge:` with its check and owner across review rounds, and is run by its owner after merge.
The migration Harm floor applies when the change adds or edits a migration across its commits.
Close asks the reviewer to score an open finding again if an old review applied that floor
to a change without a migration addition or edit.
Close and the pull request show each finding's reviewer-assigned severity and whether it blocks.
Each non-blocking finding close lists shows its own reason and its Gain, Work and Harm scores.

Settled findings stay settled. Each reader and reviewer gets earlier rounds' notes and answers,
including findings already fixed or dismissed. Do not reopen them with the same finding text
(cold reads) or title and file (reviews); report a new defect with distinct text and new evidence.
The `Not fixed:` prefix does not change a title match. A change to the dismissal's cited lines
ends that dismissal.
Forge ignores settled repeats, so they cannot block or start another round.
After a merge of main, close applies a requested dismissal to the same title and file in the
current review, even if its number changes. A coordinator cannot dismiss a P0 or required finding.
The owner decides those cases. For other findings, the coordinator may dismiss only with
`file:line` proof that the finding is wrong or outside the review boundary.
Reviewers do not check the recorded "Prototype before sign-off" allowance against the diff.
They check that the reasons for other agent-recorded allowances match the whole diff.

Close and doctor cancel only this pull request's older forge.yml runs when they block its newest queued run. Client workflows stay untouched. If a run stays active after cancellation, Forge prints GitHub's force-cancel command for the operator. It never calls that command automatically. Close keeps waiting for the new run.
When the Forge review is the only required check that failed, close retries its job once and waits for it to finish. Close still needs a passing review on the current commit.
If GitHub cancels a check on its second attempt, Forge tries it a third time.
If Autoreview reports an unreadable finding body on its second attempt, Forge can try one other
signed-in reviewer family that did not build the change. An explicit `reviews` setting always applies.
Temporary capacity and network failures retry the selected reviewer, including a selected
backup. If those retries run out, the review stays pending. Unreadable replies still govern
automatic fallback and `review_backup`.
Close and land retry failed CI test jobs once after confirmed runner loss, cancellation or timeout.
They wait for that attempt. If it also ends in a confirmed interruption, the check stays pending
until fresh checks arrive for the same revision. Assertion failures get no retry.
For other test timeouts, rerun the tests job
or split the suite. Generated pull request test jobs get 60 minutes,
while the nightly full-suite job has no hardcoded Forge timeout. The nightly
run uses the repo's groups and records one combined result for the default
branch after all groups finish.

Close saves its review before pushing. A record-only push waits for published code checks and
same-code retries even with a blocked review. Without a pull request or active run, close publishes
records first, then runs its gate after push and pull request creation. Refusal, timeout or Ctrl-C
still publishes saved records. Records can also travel with a code push. See
[close and release checks](close-reference.md) for which changes reuse test results.

### CI runners

`runner` selects the GitHub Actions runner label in the generated `forge.yml`;
it defaults to `"ubuntu-24.04"` because the starters' Playwright 1.56 browser installer
does not support Ubuntu 26.04. Sync preserves explicit runner settings.
Optional `test_runner` selects a different label for pull-request and nightly full-suite test jobs,
with one group or several groups. All other jobs use `runner`.
Without `test_runner`, all jobs use `runner`. Set the label in `forge.toml` in a settings fix whose `--done` names `forge.toml`, then run `forge sync`.
`runners` names the CI runner provider: `"off"` (the default) or `"aws"`, for private repos with Linux tests only. To turn it on, ask the owner; a first settings fix whose `--done` names `forge.toml` sets `runners = "aws"`, `aws_account = "<12-digit account>/<region>"` and optionally `aws_spend_stop = <dollars>` to stop new machines. A person then runs `forge lanes --runners setup` (first run `--budget` and `--email`, whose email later runs keep; `--max-machines` 1-4, default 2; not with `--box`). It checks the repo, Node, AWS sign-in, quota and IT ops' policy (`symphony_forge_aws/templates/aws/forge-setup-policy.json`), makes the AWS stack and prints the cost and budget email step. `forge lanes --runners status` and `forge lanes --runners off` name this clone's stack; with `runners = "off"`, all three refuse. Before a settings fix changes `aws_account`, run `forge lanes --runners off` in the old account. Only after setup reports verified does a second settings fix set `test_runner = "forge-aws"`. Forge refuses the retired `aws_runners` setting, even empty, and the `forge lanes --aws` flag: before you upgrade, remove `aws_runners` in a settings fix, keeping its account and region for `aws_account` if wanted; if the newer release is already installed, start that fix from the default checkout, which pins the older release.
For self-hosted Linux runners, initialise with
`forge init --runner self-hosted`, or set `runner = "self-hosted"` (or a custom label) in an
existing repo's fix whose `--done` names `forge.toml`, then run `forge sync`. The jobs set up uv and Python, and install
Node for Node tests, respecting version files or engines with Node 22 as the fallback.
Close and land keep waiting while checks are queued. The wait line shows minutes observed
queued during this wait: shared runners may be busy or no runner may match the runner setting.
Only `forge doctor` reports a likely missing runner, when a current check has been queued at
least five minutes and no matching job started in its sample of this repo's runs created in
the last seven days. It reads at most 100 newest runs, skips successful runs, and reads one
page of latest jobs per remaining run, without earlier attempts or older runs. Make a
matching runner available or correct the setting in a settings fix whose `--done` names `forge.toml`; run `forge sync` only if you
change the runner setting. Keep the required checks enabled.

### Enable agent merges

If an interrupted switch's fix contains only that setting and the default branch has moved, it rebuilds the same fix on the
current default branch, preserving its other settings. It leaves remote work outside that fix
alone and refuses to replace a remote branch that changes after its check. The owner still
merges the pull request. Close checks this generated fix mechanically instead of asking a model:
only `forge.toml`'s top-level `merge = "agent"` may change, with all other parsed settings equal
to the fix's merge base. Extra changes are refused without review. Tests and CI still run;
every other item keeps its model review.

## Compare builders on a past fix

1. Choose a fix merged as one commit. Get the original request, including its acceptance
   criteria, from the fix record. Find the acceptance test and its command in the merged
   fix's Proof list. In a separate control copy, check that the merged test fails for the
   original problem on the parent and passes on the merged commit. Pick another case if
   you cannot reproduce those results. Keep the merged change and its test files out of
   the builder inputs.
2. From a trusted checkout, export two fresh copies of the merged commit's parent with
   `git archive <merged-commit>^1`. Extract them into separate scratch directories outside
   the checkout. Run each candidate in a fresh session with access to its own copy only,
   without the source repository's history or the other candidate's work. Give both the
   original request verbatim. Use the same environment, permissions and time limit. Record
   the builder, model and effort for each run. When comparing models, keep the other
   settings the same.
3. Time each builder from request submission to completion or timeout. Once both sessions
   end, put the exact acceptance test and its required fixtures from the merged commit in
   each copy at their original paths, replacing any candidate versions. Run the same
   command in each copy. Record a pass only when the acceptance test runs and passes.
   For a fail, include the test failure or the reason the test could not run.
4. Report the results side by side. Use elapsed minutes for the build, and take token
   counts from the builder's usage report. Use the same token categories where the
   reports provide them and write “unavailable” for a count the builder does not report.

| Measure | Candidate A | Candidate B |
| --- | --- | --- |
| Builder, model and effort | | |
| Acceptance test (pass or fail) | | |
| Elapsed minutes | | |
| Reported tokens | | |

Name the fix and test command so another agent can repeat the comparison. One case can
catch a regression. Run several cases that represent the team's work before changing a
default. New repos get this guide at setup. Existing repos get it with upgrade or sync.

## Worker models and routing

Before changing a default, [compare builders on a past fix](#compare-builders-on-a-past-fix).

See [worker steering and session recovery](run-reference.md#steering-a-codex-worker) for questions, notes and resume errors.

`--tool` saves the builder for that item, including later rounds started by the background
runner. Use it at task or fix start to choose before the first round. With `forge land`, name
one item. Forge refuses an unavailable builder or a Claude or Codex choice excluded by
the effective `tools` setting before merging or saving the choice.
Choosing Claude or Codex at task or fix start requires its SDK so the runner can build it.

An explicit `--tool claude` choice for frontend work uses the Claude entry in `[models.build]`
for the first round and `[models.fix]` for later rounds. Forge prints the model source.
Other user-facing work uses `[models.design]`. Tasks and backend fixes use `[models.build]`,
and other fixes use `[models.lite]`. Codex task repairs through the SDK use `[models.fix.codex]`.
Forge uses the family's default when no entry applies. After a failed non-design round,
Forge can raise the effort to the family's highest level.

Items with no saved choice keep the repo's usual routing.

Every Codex worker, plan reader and review runs with low model verbosity, no reasoning
summaries, and a developer instruction to write no progress commentary, only the final handoff
and any question. Forge sets these for each thread, including resumed threads; neither
`forge.toml` nor user or project Codex settings can turn them up.

For a code question that needs a read across many files, use the session's `explorer`
subagent role. It uses the explore entry in `forge.toml`.
To ask Codex, Claude or Gemini, run `forge ask "<question>" [--model <model>] [--effort <level>] [--new]`.
Forge continues the last conversation in the same checkout and model family. Use `--new` to start a fresh conversation.
Switch model families to start a fresh conversation in the selected family.
Every ask runs one read-only turn immediately on demand without joining the worker queue and prints the answer.
The model name picks the family (`--model` wins over `[models.ask]`), and with no model Forge asks the other family of the session.
Use `--effort low|medium|high|xhigh|max` to replace the configured thinking level for that question only.
If Gemini does not offer the requested level, Forge refuses to send the question and lists the available levels.
Without a matching `[models.ask]` entry, Forge uses the selected family's `[models.lite]` entry.
Gemini asks use high when neither the flag nor the chosen entry sets effort.

Each kind in `forge.toml`'s `[models]` table may have a Codex, Claude or Antigravity entry.
A single entry uses the model name to pick the family. Names starting with `gpt` use Codex,
names starting with `gemini` use Antigravity, and other names use Claude. Workers use their selected tool's entry,
and explorers use their host's entry. Workers and plan readers with no entry use Forge's defaults.
Codex build, fix, lite and design default to `gpt-6.3-astra` at medium effort.
Codex plan reads default to `gpt-6.3-astra` at high effort. New repos use the same model
and effort for Codex reviews. Upgrade replaces
`gpt-6.1-terra` with Astra at high effort for normal and working-prototype Codex reviews.
Claude build, fix and lite accept a `subagents` and `subagent_effort` pair, or use
`claude-haiku-5-5` at high when neither is set. With that stock pair, SDK debugger, security
and performance helpers use `claude-sonnet-5-5` at high. A different pair applies to every
SDK helper, including `general-purpose`. These options affect only the Claude builder's turn, not other
Claude sessions or settings. Codex helpers keep their configured pair, defaulting
to `gpt-6-luna` at max. Neither tool's helpers change effort after a failure.

After `forge sync`, Codex sessions opened in the repo can use every shipped role, including
`fixer`. Sync keeps the team's other registered roles. The default subagent model and effort
come from build's Codex `subagents` and `subagent_effort`, falling back to lite's pair when
build has none. With neither pair, sync leaves the defaults unset. Hands-on Codex roles use
that same pair when set, so their worker model does not override the subagent budget.

Claude build, fix and lite default to `claude-sonnet-5-5` at `low` effort.
Claude design, including frontend, defaults to `claude-sonnet-5-5` at `high` effort.
Claude plan reads with no Claude grill entry use `claude-sonnet-5-5` at `high` effort, including when Claude is the only installed tool.
`forge init` writes Sonnet at high for Claude plan reads and reviews.
Existing model and effort entries stay unchanged after upgrade and sync.
After a red close test, a blocking review finding or a failed required check named
in `checks`, the next build, fix or lite round uses at least high on Codex and
xhigh on Claude, keeping a higher configured effort. Optional failed checks and
owner notes do not raise it. The same worker thread continues with the same model;
only that turn's effort changes. Design, cold reads, reviews and sign-off keep
their fixed effort. Forge's defaults and ladder never choose none.
Claude Code chats hand their own work to background helpers. Separate Claude rounds
use the Agent SDK. Native rounds record no token counts and request effort in
their instructions, and their records and round lines label it requested because
Forge cannot check that the host applied it. A continued native Codex helper can
retain its first effort. Each run records its round number and effort. The board
and story history show `built at <effort>` in the round line, and omit it for old
records without effort. The pull request's "How it went" block also has a build line with the
builder model and effort, token lines for build, review and plan read, the change size when
ready, and `Cost: unavailable`.
Claude planner and architect roles use the plan-read entry; debugger, security
and performance roles use Sonnet 5.5 at high effort. Reviews, including prototype sign-off,
use the selected tool's `models.review` entry. With no Claude review entry, Forge uses
`claude-sonnet-5-5` at high effort. Unset Codex review settings use Autoreview's defaults.

Existing model entries stay unchanged on upgrade. To opt in, start a settings fix whose `--done`
names `forge.toml` and set each of
`[models.build.claude]`, `[models.fix.claude]`, `[models.lite.claude]` to Sonnet at low.
Set `[models.design.claude]`, `[models.grill.claude]` and `[models.review.claude]` to Sonnet
at high, and `[models.grill.codex]` to `gpt-6.3-astra` at high.
For a missing implementation entry,
add a top-level line before the first table, replacing `build` with each kind:
`models.build.claude = { model = "claude-sonnet-5-5", effort = "low" }`.
For plan reads, use this line:
`models.grill.claude = { model = "claude-sonnet-5-5", effort = "high" }`.
If build, fix or lite has a single entry, move it to its family's table before adding the
Claude entry. Then run `forge sync` to refresh subagent roles. Existing review entries stay
unchanged and still set the review model and effort.

Routing settings (`tools`, `workers` and `models`) come from the default branch's `forge.toml`, plus the clone's `forge.local.toml`, unless a branch changed that key itself; after a settings fix whose `--done` names `forge.toml` changes them on the default branch, run `forge sync`.
With `tools = "both"`, `forge.toml`'s `workers` says who builds each task and fix.
`forge work` prints the worker,
model and effort it starts with, and why; `forge next` names the worker beside each ready task:

- `codex`: everything on Codex; user-facing work uses `[models.design.codex]`.
- `claude`: everything on Claude; user-facing work uses `[models.design.claude]`.
- `split`: user-facing story tasks on Claude, everything else on Codex.

Split routing also applies in Forge's source repo: a task row's `User-facing: yes` selects
Claude and its design entry. `forge init` writes `workers = "claude"`; existing repos keep their setting.

Codex app-server turns run at normal speed by default. Set `codex_fast = "needed"` in
`forge.toml` (in a settings fix whose `--done` names `forge.toml`) to use the selected model's Fast tier for every fix, from the second worker
round onward, or when other planned work waits on the item (the board's `waits_for` dependencies).
Other turns run at normal speed; models without Fast also run normally. Fast uses more of your Codex allowance.
The optional `codex_fast` setting in `forge.toml` defaults to `"off"`; in a settings fix whose `--done` names `forge.toml`, choose `"needed"` to enable
Fast or `"always"` to request it on every Codex turn. `forge doctor` shows the policy and whether the last Codex turn ran
with Fast. When Fast is wanted but the model does not offer it, the run's first line says so.
Every turn, including capacity retries, records the
requested tier and the tier Codex reports; an unreported tier stays unknown.
The app-server route needs the Codex SDK. `forge doctor --fix` installs it in Codex-only repos without Claude.

When a side job meets the working-style rules for a helper, use one of Forge's subagent roles, which
`forge sync` writes for both hosts from `forge.toml`'s models: `explorer` to read and trace code;
`planner` and `architect` for planning and design choices; `debugger`, `security` and
`performance` to diagnose; `worker`, `coder`, `frontend`, `tester` and `refactorer` to build.
The diagnosing and planning roles change no files. Building an item still goes through
`forge work`. To change a building or planning role's model or effort, change `forge.toml`
in a settings fix whose `--done` names `forge.toml` and run `forge sync`.
Codex roles use their host's entry when the kind has per-tool entries. With a single entry, a model
from the other tool is omitted so the Codex role uses the session's model. Claude building
roles use their implementation entry or Sonnet at low effort. Claude planning uses the grill
entry or Sonnet at high effort. Claude diagnostic roles use Sonnet at high effort.

Set a model explicitly on every ad-hoc subagent you start outside Forge's roles,
including the built-in general-purpose agent. In Claude Code, use Sonnet for analysis and
research, and Haiku for sorting and search.

The explorer uses the read-only `explore` kind. A fix's first build round uses `lite`.
The explorer defaults are `gpt-6.1-terra` at medium effort for Codex,
`claude-haiku-5-5` at high effort for Claude, and `gemini-4-neon` at low effort
for Antigravity. Forge uses the defaults for missing entries and keeps configured entries. Run `forge sync` after changing
explore settings to update the native explorer roles.
## Client CI setup

Use `.github/actions/forge-setup/action.yml` for steps that run before CI tests.
Forge creates the action at init with no setup steps. Upgrade or sync moves
existing client setup steps from `forge.yml` when it creates the action.
Forge leaves an existing setup file alone. If Forge cannot move a step safely,
it names the step and stops. Put steps that need their own job in a separate workflow.
