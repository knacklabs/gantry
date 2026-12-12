# Run reference

Open this file for machine queues, board JSON fields and the Claude Code pane.

## SSH build setup

To enable builds on a team-owned Linux machine, get the owner's agreement, then set `boxes = "ssh"`
in a settings fix whose `--done` names `forge.toml`.

Each developer runs `forge lanes --box setup --host <name>` once; later setups omit `--host`.
Setup checks ssh, git, the pinned Forge version and each tool's readiness. It installs the Codex
kit after sign-in and the Claude kit when Claude Code is installed. It saves the machine when any
tool is ready. The developer signs in on Linux with each tool's subscription, trusts the Forge
clone in Codex and uses the saved Antigravity profile for its builds. Relay each unavailable
tool's next step and run setup again after sign-in.

The Linux worker runs `forge test`, streams build output to the laptop and sends back its commits.
Use `forge stop` to stop a running build. If Linux cannot take the build, Forge gives the reason
and uses the same tool on the laptop. If the connection drops after the build may have started,
run `forge work <item>` to check the round and recover its commits before the next round, even
after setting `boxes = "off"`.

To turn builds off, a settings fix whose `--done` names `forge.toml` sets `boxes = "off"`, then
each developer runs `forge lanes --box off`. The command lists uncommitted changes, ignored files,
stashes and commits not yet back. Show the list and offer `forge work <item>` for missing commits.
Run `forge lanes --box off --yes` only after the developer agrees; this deletes the folder.

## Machine views

Forge gives agents half the available cores (at least one place), across all repos. Work rounds
share a line. A builder lends its agent place while its test command waits or runs, then
waits for an agent place again before the command returns to its round. Returning builders
and repair rounds after failed tests go before new builds. Plan reads and close reviews
take no place in that line. New builds pause when more than twice the test lane's places
are waiting for tests; they start again when waiting test items fall to the place count or below.
For example, with two test places, five waiting test items pause new builds, and two or
fewer let them start again. This applies to new and upgraded repos on this release.
Every run, including
tests, reviews and plan reads, waits while the machine's
one-minute load per core is 1.5 or more, even when no other Forge run is active; where the OS reports no load
(Windows) the memory and core budgets still apply. Within the remaining work, items that other planned work waits on go
first, first-come within each group; each waiting run says its place and why. The test
lane makes all test runs share one process budget: the cores left after the agent share and busy
local CI jobs, with at least one process. Small selections count too. Each run takes its allocation
from the remaining budget. A worker's test runs use at most two processes. Nested pytest pickers
keep the parent run's allocation. Older-release entries without an allocation count as the old
default share, half the machine's cores. `forge doctor` names these older runs and shows both lane
budgets, free memory and its floor, test processes in use, and busy runners.
Every run waits when free memory is below 1.5 GB or ten percent of RAM, whichever is larger.
An unreadable memory source does not block work. Each busy local `Runner.Worker` reserves one core
from Forge's half-core budget, with at least one core left for Forge. Waiting runs check memory
and runner use again on each pass and start when capacity returns. On Mac and Linux, doctor warns when a GitHub Actions self-hosted runner
runs on this machine: its CPUs count against Forge's load limit.

`forge board --json` includes both machine-wide lanes, their sizes and entries in queue order,
alongside OS load and memory. Each entry has an `id`, `kind`, `repo_root`, `repo_name`, `item`,
`model`, `effort`, `joined_at`, `started_at`, `process`, `output_path` and `progress`.
Waiting entries have no start time. Test output and progress are null until the test runner sets
them. The process includes its pid and start identity; a reused pid cannot hold an old place, but
the run keeps it while its own Forge process runs.

Only a person runs `forge stop <item>` (optionally `--repo <root>`) to stop that item's entries in
both lanes, or `forge stop --id <id>` to stop one entry. The host asks for confirmation first.
Workers never run it. A waiting run leaves the line; a running run's verified process tree ends
before its place is freed. An unverifiable identity refuses without terminating anything.
Stopping an item also clears its abandoned item lock when no live run holds it, so the next
round can start even when the coordinating session stays open.
This applies to runs Forge launched. A handed-out native run has no process tree, so
`forge stop` frees its hold and the coordinator stops the subagent in its session.

`forge lanes` and the Claude Code pane show the SSH machine's name on the run's row.
In `forge lanes --json`, the row has a `host` field and `free: true`. The build uses a
place on the SSH machine. The laptop's build meter counts its local runs.
The usual stop command and the pane's Stop run button check the process and its group
on the SSH machine. Forge confirms the stop after the group and its workers end.
If Forge cannot verify the stop, check the round on the SSH machine. Use `forge work <item>`
to check the pending round and bring back its commits before starting another.

Lanes record each item's title when it joins, so other repos' stories and tasks keep their
plain names in rows and in the stop confirmation.
In Claude Code, `/forge` opens a live pane of this laptop's runs: builds, tests and reviews in
the order Forge took them in, each with its round and time. A line above them says if an item
needs the person. The pane has two buttons for the selected run: `Open output`, and `Stop run`,
which asks the person first and is not offered for a build that runs as a subagent of the
session. The desktop app (Claude Code 2.1.299 or later) draws meters, cards and the last three
output lines; the terminal draws plain lines. Where no pane can show, `/forge` answers with the same lines as text.
`forge lanes --json` is the one read the pane makes, every 3 seconds while it is open. Its rows show every release's runs;
an entry that an old release wrote with no start or item is left out. Each row has `step`
(`editing <file name>` for a build whose step Forge knows), `waiting` (true until the run holds
its place; a build that lent its place to its tests waits), `first_started_at` and `elapsed`.
`elapsed` counts a wait from joining the line and a started run from its first start, so a
commit nudge does not reset it. A review row has an `output_path` that already holds the
review tool's lines while it runs. The top level adds `busy` (a run waits for a free place) and
`needs_you`, a list of `{title, repo_name, repo_root}`: items on this laptop, in any
remembered repo, that wait for the person (a worker question, a stop that waits for the owner's
choice, or a cold read stopped at its round limit) and have no build round that runs or
waits. It reads only files on this laptop. New repos receive the mod on setup; existing repos receive it on
upgrade and `forge sync`. When Forge does not answer in time (0.3 s; 0.6 s on Windows), the pane keeps
its last rows and adds a line that says how old they are. The mod adds no background work or dependencies.

`forge board` opens the board as a live page on this computer: a server on 127.0.0.1 at a free
port, with a per-run token in the page address that every request must carry, so no other computer
and no old link can open it. The page refreshes by itself when the work changes, and the server
stops after 30 minutes with no page open, or when you press Ctrl-C. While no page is open,
it does not fetch or rebuild. An open events stream keeps it live. With a page open, it rebuilds
only the rows whose inputs changed and fetches from GitHub at most once a minute.
`--out <path>` writes every item's facts as JSON instead,
finished ones included.

`forge board --json` prints JSON for the Claude Code mod and
other readers. The usual commands still print text. The view
includes `version` (the running Forge release) and `repo_root` (the resolved main
worktree path, shared by the repo's worktrees).
`forge board --json` uses a 60-second GitHub cache, while text
`forge next` reads GitHub live.
Pull request creates, edits and draft changes keep this shared cache. They show within a minute.
Merges clear it at once. Each command fetches the default branch's settings at most once.
After close, a matching receipt still shows "ready to merge" while the cached list lacks the pull request's link.

Both views' `items` has one row per story and fix, with tasks in the story's `children`.
Finished stories, tasks and fixes older than seven days are left out of `--json`;
`--out` keeps them. The live page reads the same rows, so each state and time on it matches the
JSON. Each story shows its key small beside its title, the one ID on the board. Story rows carry
`read_rounds`: each cold-read round of the plan with its number, its findings' first lines and
their dispositions (`cut`, `defer` or `keep` with its `reason`), and `read_at` on the latest round
only. Each call reads current state without a history cache.
Assigned merged parts stay omitted rather than appearing as unstarted. Backticks around
task IDs in the plan are ignored by the board.
`forge board --json` supplies `dependency_maps`: one entry per roadmap story
with `planned` (false for a story with no plan yet, which has no parts), `done` (its finished
parts) and its full planned parts, plain titles, labelled states and `waits_for` item references,
including old merged dependencies omitted from active rows. Each unfinished part has `column`:
0 when it waits on nothing unfinished, else one more than the largest column it waits on, across
stories, so parts in one column can run at the same time; parts that wait on each other share a
column and say so in `note`. Finished parts have a null `column`. When fixes are open, an entry
with `kind: "fixes"` lists them in column 0 with `running` and `started_on` (the story part a
stacked fix was started on). Startability and scope
blockers come from the same rules as `forge next`, including approval and required rereads.
Both views add `team`: `sentence`, `counts`, `needs_you`, `in_progress`, `blocked`, `pace`,
`go_live`, `trends` and `around_forge`; a key not worked out yet is null. Every story, part and
fix row has one `state`, and `team.counts` counts each kind apart, finished ones included:
`stories` (done, building, approved but not started, waiting for approval, planning, no plan yet),
`parts` of approved stories and `fixes` (done, ready to merge, in progress, to do), and
`finished_last_7_days`. A story is building only once one of its parts has started. Rows also
carry `merged_at`, and `approved_by` is a name or null.
GitHub's pull request lists are read at most once a minute: the open ones and one search per
week for the last six full weeks and this one.
`team.pace` counts parts and fixes merged on the default branch per full week (Monday to Monday
UTC) for six weeks. `team.go_live` gives a date range for the parts of approved stories still to
merge, from the last three and six weeks' pace: `range`, `about` when the two agree, `not enough
history` when the oldest merged part is under three weeks old or the last three weeks merged none,
or `done`; it counts the stories with no plan yet as the unknown, and `team.sentence` says the
same in a count, not names. `team.in_progress` lists the stories and fixes in
progress (`id`, `title`, `kind`, `state`). `team.trends` counts merged pull requests per week for the team and each person
(alphabetical, no totals or ranking), split into through Forge (a `story/`, `task/` or `fix/`
branch) and around it; `team.around_forge` lists the ones merged around Forge in the last 7 days.
Both are null without GitHub, and a week capped at 1,000 results is null.
`team.needs_you` lists every item that waits on a person, oldest first, each with its `reason`,
`since` and `waited_seconds`: `approval` (a plan waiting for approval), `review loop` (a review
loop or stuck-worker choice), `worker question`, `conflict` (a merge conflict close stopped on),
`merge` (a ready pull request a human merges), `blocked plan` and `failed run` (the latest full
test run on the default branch failed: `kind` is `run`, `id` is `run:<workflow file>`, `url` opens the
run on GitHub, and `fixing` is true while an open fix names that run), with the question or the
problem `forge next` reports in `detail`. Close and `forge work` publish
these waits to the pull request, so every machine lists the same ones; answer a worker question
with `forge work <item> --note` on any machine. `team.blocked` lists started parts and fixes
idle 24 hours or more (`stalled`) and the unfinished part the most unfinished parts wait on
(`blocks the most`), longest first, each
with `detail` and `seconds`. `team.sentence` counts both. Ask the human about each Needs you
item as `forge next` words it. For a `failed run`, start the fix that `forge next` names; do not ask the human.
Active parts and fixes show recorded
Build, Tests, Review, CI and Merge times for their current round, with the current stage
marked. Missing times remain unknown. New clients get this at init; earlier adopted clients
get it after upgrading Forge and syncing. Cards and JSON use the same `status` and `took`
derivation; running stages include their elapsed time. Roadmap completion marks the story
and its parts finished. Finished items never stall; idle items past one day expose
`stalled`, `idle_seconds`, and `waits_on`. A story's idle clock includes its parts' activity;
a running part keeps the story active and a finished part resets its idle clock, including
a merge reported by GitHub before its commit is fetched. An older
worker round or a worker whose recorded lock is demonstrably dead is not a live run.
Live readers, workers and reviews take precedence
over a saved status, including in `forge next`. Approval history uses one display name per
Git email, honoring mailmap, and fix titles shorten at a word boundary.
Each row has `id`, `kind`, plain `title`, `stage`, `worker` (kind, model and
`started_at`, or null), `pr` (number, url and checks: pass, fail, running or unknown),
`findings` (count and titles), `round`, `stages`, `total_seconds`, `occurrences`,
`approval`, `needs_person`, and its own `next`. `needs_person` is true while the item waits on
a person, by the same decision as `team.needs_you`.
A story awaiting approval has `approval.doc`, the
absolute path to its document in its own worktree; other rows have null approval.
Task and fix rows add `time_breakdown` and `rounds`; story rows add `outcome` (null until done).
An empty board has an empty items list. Missing state shows unknown. No run start,
end, round or occurrence id is invented when its producer has not recorded one.
The last task's merged outcome marks its story done, even when the saved story
state still says approved. New clients get these views and this guide at init;
existing clients get them after upgrading Forge and running sync.
Tasks and fixes are ready only while close's clean review matches the pull request's head
(the local branch when it already holds that head) and the checks are not failing. The clean
review is this machine's receipt or the readiness close published in the pull request, so every
machine agrees. On a machine with no worktree for a ready item, its next step names the person
who started it to merge it from their machine (or, in a human-merge repo, the pull request to
merge); with the worktree here but no receipt, it is `forge close <item>`, which checks it again
and writes the receipt that `forge merge` needs. A failed
rerun shows `checks failed` with `forge work` as its next step, even after a successful
close. A running rerun or unavailable checks retain a matching receipt's readiness;
green checks alone cannot grant it. The item's next step uses the same evidence.
If the next step cannot be checked,
the row stays visible with no runnable command; check the connection and run `forge next` again.

Stages are Build, Tests, Review, CI and Merge, in that order. Each carries status,
started_at, ended_at and seconds for the current round from Forge's timing records;
unrecorded values are null. For tasks and fixes, total_seconds is elapsed time from the item's recorded start
(or first recorded activity) to now, including idle time; a finished item needs a recorded end.
Their snapshot already includes live time, so do not add a running stage's timer to it.
Worker-owned tests are separated from building in the breakdown, while close's tests and
`forge test` still appear in the Tests stage. A skipped test has status skipped. Run starts and ends
provide live worker and reader metadata; completed timing durations supply stage end
times. Values remain null where the producer has not recorded them.

`time_breakdown` separates building, own tests, reviewing, fixing findings, waiting for CI,
waiting in line and waiting for the owner. Time without a recorded activity stays unmeasured.
When Forge reads local history and finds that a run's process has ended, it records one end for
the interrupted run. It counts queue time through a recorded admission or departure. If Forge
cannot verify when a run or wait ended, the unverified time stays unmeasured. New repos get this
behavior at setup. Existing repos get it on upgrade.
The legacy `nothing_running` field stays null for new observations. Overlapping steps count once:
tests and recorded waits come out of the enclosing worker's time. `rounds` retains each round's
plain `line`, its finding titles, priorities and files, and its new and repeated finding counts.
Round lines number review attempts; the row's current `round` still identifies its worker turn.
Repeated means the same title and file appeared in an earlier recorded review. A missing
earlier review makes unseen findings' new-versus-repeat counts unknown. Repeats observed in the
retained history remain known even beside unseen findings whose classification is unknown.
CI lines distinguish passed, failed and gave up while queued or
running; losing contact with GitHub without a known result stays unknown.
An earlier release's failed CI timing without an explicit result also stays unknown.
Old records are not filled in with guessed findings, durations or zeroes. A known original start
can give an elapsed total even when some earlier activity is unknown; that unknown time is not
called idle and the known breakdown need not add up to the elapsed total. Gaps between legacy
timings stay unknown, including gaps after newer activity records. Earlier run and question events
do not establish completeness; historical questions without a recorded end stay unknown.
How it went also shows timestamps for holds, owner decisions, waits and resumed work.
The first recorded start survives commit rewrites and a fix moved into a story and its first part.
The first part also keeps the fix's recorded work and reviews. Upgrade repairs earlier published
starts and labels old compacted gaps as unmeasured time. Close refreshes How it went when it sees
a human merge. An agent merge refreshes it after GitHub confirms the merge. Both use GitHub's
merge time, so a later observation does not extend the final wait.

Quote the item's round lines when explaining a long run, then quote the relevant breakdown
categories rather than adding overlapping stage timers. The board page shows these same
details. The pull request's short **How it went** section comes from the same logs and keeps
earlier findings after later reviews. Forge keeps the pull request body in an agent squash
merge; when the human merges, keep this section in the squash commit body too. New repos get
this guide and the recording behaviour at init; previously adopted repos get them on upgrade
and sync. Their earlier unrecorded history remains unknown. If a fresh clone or missing local
logs cannot reconstruct already published measurements, How it went retains them and shows
the current checkout's observations separately. Quote each snapshot separately; do not add
their totals, because their intervals may overlap.

Quote the item's round lines when explaining a long run, then quote the relevant breakdown
categories rather than adding overlapping stage timers. The board page shows these same
details. The pull request's **How it went** section carries intervals, review rounds (including
clean reviews), and waits with their ends. The shared record has a fixed size: while it is over, the oldest
detail of any kind (round lines, intervals, then raw events such as repeated CI waits) folds into
one "Rounds 1–N" line of totals and finding counts, oldest first; the newest round keeps its own numbered line,
and its folded retries add to it. Free text in each entry is cut to 300 characters, and a round
too big on its own, such as a huge review, folds whole into its line. Live progress stays local. So a
long item stays inside GitHub's body limit, and folding never changes its total time. Close and merge retain observations from other
checkouts and recompute repeated findings and overlapping time. The board reads this shared
record alongside local observations; `source` says which it had. A GitHub merge ends the last
wait at its merge time and names its merger. Story time counts each instant once: working when
any part or recorded plan read is working, waiting when none is working and any is waiting,
otherwise unknown. Inside a part's folded time range, the story's split between working and
waiting is approximate; the totals stay exact. Human times use rounded plain units; JSON keeps raw seconds. Rebuilt history
keeps its label and missing evidence remains unknown. New repos get this at init; existing
repos, including earlier adoptions, get it on upgrade and sync.
Worker questions and their answers refresh an existing pull request's record; a question before
its first pull request stays local. A first-close merge conflict opens the pull request so its
owner wait travels too, and resolving it records the wait's end.
Resuming work ends a published merge wait even when another checkout started it. History
refreshes retain the pull request's readiness; close publishes readiness for a newly checked head.
Board and next reads use the current pull request history and head; cached checks apply only
to the head they describe.
Questions on older pull requests without local publication evidence stay local.
Every pull request body stays within GitHub's size limit. Forge leaves tool-command prose out
of the shared time record, shortens duplicated and advisory detail before the contract, and
says plainly when it shortened anything. Exceptionally large time histories retain recent
evidence and current readiness; omitted time stays unknown. Full contracts and proof stay in git.
Items report working, waiting and unknown seconds alongside their detailed categories. An
unfinished story's runway continues through now, including unknown time after its last read
or recorded part activity; a read without a duration establishes a date, never guessed work.

Live rows add `activity` (status and a running action), `idle_since` and `stalled`
after 24 idle hours. A recorded worker adds tool, model, effort, round, start,
elapsed seconds and its latest tool step; close's live `tests` adds elapsed and
done/total where the runner reports progress. `gates` has plan_read, review and ci,
each with status; blocked reviews add count and running CI adds elapsed seconds.
PR failures list job and cause (timeout or failed); findings add items with title
and priority and a dismissed count. Both views' `events` list the last 20 run,
review and question records as time, item and one plain line, newest last.
Queue places stay absent until the shared lane entries ship.

The newest 25 open pull requests get checks in one GitHub request, cached for 60
seconds in the shared Git directory. Older pull requests and unreachable GitHub
show unknown checks. Required checks, including matrix variants, must succeed;
skipped or neutral required checks show fail, while optional ones count as passed.
A failed check occurrence keeps GitHub's own identity:
`check-run:<databaseId>:<completedAt>` or `status:<id>`. A rerun with a later
completion is a new occurrence. Each occurrence has id, kind and plain title;
run completions, undismissed review findings (including advisory findings) and unanswered
worker questions retain the ids in Forge's event records. Advisory occurrences do not
change the merge gate. Readiness uses the clean review's id plus the current head
commit. Runs that start and finish between board refreshes still appear as completions.

Both views' `next` contains `command`, `line` and `step`. Command is the first Next line
only when it is one runnable Forge command without a placeholder or alternative;
otherwise it is null. Line carries the plain current state from the text report. Step is
the first Next line's text even when it is not one runnable command, or null without one.
Release notices appear in the text output and never replace the machine view's state line.
Use each board row's next step for that item, never another
item's step. Machine views do not grant approval or permission to merge.

The shared mod contract fixture is `tests/fixtures/board.json`; command coverage
in `tests/test_machine_views.py` checks the board view against it.

## Claude Code plugin core

The Claude Code mod reads `forge lanes --json`, runs `forge` commands and draws; it never
edits repo files or replaces the commands' approval and merge rules. While the pane is open it
reads every 3 seconds and redraws each second; a closed pane reads nothing. The read gets 0.3 s
(0.6 s on Windows). A read that fails or is late keeps the last rows and adds
`Last update <age> ago. Forge did not answer.`; with no earlier answer the pane says only
`Forge did not answer.` An older Forge with no lanes command fails the same way. The pane never
says that nothing is running before Forge has answered once.

## Installing the mod

`forge sync` installs or updates the mod, the Claude Code plugin `symphony-forge`, from
Forge's latest release at user scope, one per machine, independently of each repo's pinned
Forge version. It needs Claude Code v2.1.287 or newer on PATH. When the `symphony-forge`
marketplace is missing, sync runs `claude plugin marketplace add vrknetha/symphony-forge`
(or `https://github.com/vrknetha/symphony-forge.git` when the old `forge` marketplace already
uses that shorthand), then always runs `claude plugin marketplace update symphony-forge`. When a
`symphony-forge` marketplace from another source is already there, sync changes nothing and
prints one warning: remove that marketplace in Claude Code, then run `forge sync`. It runs
`claude plugin install symphony-forge@symphony-forge --scope user` for a new user install, or
`claude plugin update symphony-forge@symphony-forge --scope user` for an existing one.
Sync writes no repo files for the mod; Codex's setup and workflow are unchanged.

Earlier releases called the plugin and its marketplace `forge`. Sync moves Forge's own old
install only when the `forge` marketplace comes from `vrknetha/symphony-forge` or
`knacklabs/symphony-forge` (GitHub shorthand or its HTTPS URL), and only after the new plugin
is installed and listed and its `.claude-plugin/plugin.json` names it `symphony-forge`. Then it
runs `claude plugin uninstall forge@forge --scope user` and then
`claude plugin marketplace remove forge --scope user` when no other install uses that
marketplace. A project's own declaration of that marketplace stays in its settings. Until a
Forge release whose plugin files carry the new name, sync keeps the old install and prints one
warning; a later sync finishes the move. Another
publisher's `forge` plugin and marketplace, and a `forge@forge` whose marketplace is gone, stay
as they are. The pane setting "When the Forge pane opens" goes back to "typed"; set "always"
again in `/config`. Type `/reload-plugins` or restart Claude Code once after the move.

Without `claude`, sync skips the mod. A failed install or update (including no
network or old Claude Code) prints one warning line and sync still succeeds;
run `forge sync` to retry. `forge doctor` warns when Claude Code is missing or
older than v2.1.287 and keeps exit status 0. In a running session, use
`/reload-plugins` or restart to load the updated mod. Desktop's WSL sessions load
no plugins; use the `forge` command there.

The pane and its Stop action look for Forge on PATH, then in the user tool folder.
They run it in the session's repo root without a shell. The pane shows separate
messages when it cannot find Forge, when Forge takes too long, and when the
command fails.

## Approving with the pane

The pane has no Approve button: Claude Code's mod API cannot supply the story's exact text
to its native plan-approval prompt. Use Plan Mode and the story doc `forge next`
names, following Planning a story in [the guide](SKILL.md#planning-a-story). The existing approval hook and its trust
checks are unchanged. Plan Mode remains the approval path in Claude Code, Codex,
the VS Code chat panel and sessions without the mod; installing the mod changes
no approval rule.

## Steering a Codex worker

When the owner narrows or splits a stopped story part, close writes the choice into that part's
builder details and merges the plan into the task branch. The next worker round gets those details.
This plan update keeps the code review when no other reviewed input changed.
For a fix, follow the printed `forge fix amend` step to update its Done when before more work.
Narrow stays a choice at a stuck-worker stop. Review-loop stops use more, split or accept.

You can continue, close and merge published work on another machine with `forge work`, `forge close` and `forge merge`.
Before every work round, Forge fetches and merges the default branch before it reads settings or writes the brief. Routing settings (tools, workers, models) come from the default branch unless the branch changed that key.
When .test_durations is the only conflict, work and close keep both JSON objects' entries, use the default branch's values for shared keys, and commit the merge. This also applies when close replays a stacked item after its parent merges. A rejected automatic commit aborts the merge and keeps the usual conflict stop. Any other conflict keeps the usual stop.
If that merge conflicts, the worker gets its normal full brief with one added line to finish and commit the merge first.
Close then reviews only conflict repairs and later edits when an earlier clean review still covers the task.
`forge work` refuses a fix or task whose pull request is already merged. Start a new fix with `forge fix start` for follow-up work.

Claude SDK workers get their helper roles and `general-purpose` through turn options only.
Each worker kind uses its `subagents` and `subagent_effort` pair, or `claude-haiku-5-5` at
high when it has no pair. With that stock pair, debugger, security and performance use
`claude-sonnet-5-5` at high. Design turns use the build pair. Helper settings stay the same
after a failed round and set no process-wide value or `settings.json` value.

A recorded result or merge frees the builder place even with an open coordinator session.
Pending hand-back still works and frees the
lock on success. With no live process or lock, the board and `forge next` show stopped
work and give `forge work <item>` for an unfinished round.

Forge ignores a dropped fix whose checkout no longer exists.
Forge refuses the discovery placeholder "Find the problem to solve" before it creates a fix
branch. Use `forge start "<the idea>"` to explore the idea. Discovery asks a question and starts
no fix.
Only the human decides to drop a fix. Leave `forge fix drop <fix> --because "<reason>"`
to the coordinator after a clear yes. `forge fix drop <fix> --undo` restores it; a restored
fix needs `forge close` again before it is ready.
Restore a dropped fix before you start another fix from its checkout.
Merge and drop keep ignored non-cache files and untracked files, except unchanged Forge hook files.
The output names the kept folder and up to three paths. Keep those files until the owner decides what to do with them.

To merge only an owner decision, put the exact record path and the intended change in Done when.
For `.factory/stories/<KEY>/story.json`, use the word `outcome`, `hold` or `drop` for that decision.
For an idea list edit, name `plans/ideas.md` and describe the edit. Use the usual review and checks.

Generated client CI on a `windows-*` runner wraps `forge test --change` in PowerShell.
It runs the configured test command with the same shell as a local close on Windows.
Use `pwsh -File "<path>"` to run a PowerShell script. Each platform runs the command once;
Forge retries only infrastructure failures. The trusted PR gate keeps its command.

See [worker models and routing](settings-reference.md#worker-models-and-routing) for builders, models and helpers.

If a builder leaves a merge open, Forge asks the same builder once to resolve the conflicts,
run its checks and commit the merge. If the merge is still open, Forge lists the files with
conflicts. Run `forge work <item>` to send an open merge back to the builder. Land waits for
the merge commit before it uses the item's checkout.

When `forge work` says Claude ended without running a turn, no worker ran: Claude is often
waiting on a prompt, such as a review of changed hooks. Run `forge doctor --fix` in the item's
checkout. Then run `forge work <item>` again. If no turn runs, inspect the saved log.

Send `forge land <item> --note "<text>"` or `forge work <item> --note "<text>"` from any
checkout of the same repo on the runner's machine. A queued receipt confirms the note belongs
to the active round. A starting builder sees it under "From the coordinator" in its first
brief. A running builder gets a follow-up in the same conversation. If handback prints a
note, send it to the same subagent and hand back its reply. When a round no longer accepts
notes, run `forge next` for the current step. When land is closing or waiting for checks,
or an older build cannot receive notes, wait for the run to end before you run `forge next`.
If the item is idle, use work for one round or land to continue through close. Each note
applies to one round and keeps the approved Scope. One round with a note clears every answered
question. `forge fix allow-large` or `forge fix amend` clears every question in a paragraph that
names that command, even a second question there that it
does not answer. Another machine sees a question cut to 300 characters: the command clears
it only when its name comes before the cut. When it comes after the cut, you cannot see it, so ask
the worker to repeat the question shorter. A question that asks for other commands clears only with
a `--note` round. Read a close finding and the code it cites before deciding
whether the worker needs a note or the finding should be dismissed with evidence.

If a worker ends with a `Question:` paragraph, answer with `forge work <item> --note "<answer>"`. Until the answering
round completes, another work round without a note and `forge close <item>` both refuse, and
`forge next` shows the question with that answer step. The
answer returns to the same conversation when it can resume; a fresh brief carries both the
question and answer. Workers change files outside Scope that the change needs and name them in
the handoff, so answer a Scope question only when the change isn't needed. If the answer needs a
choice the item does not settle, get that choice made before sending the note.

When a round ends with changes left uncommitted, `forge work` continues the same conversation
once, repeating its test instructions and asking it to commit. In a local-test repo, the worker
runs related tests through `forge test` once at the end of the turn, reruns only failures and commits any fixes. In a
CI-test repo, pull request CI runs the tests. A worker's `forge test --change` runs
separate lint and type checks without a test slot. Checks bundled with tests run in CI. Only
if changes are still uncommitted after that does it warn, naming them: `forge close` reviews only
what is committed, so look at them before closing.

Continued worker rounds repeat the selected test-place instruction and its commit order,
replacing any earlier full-suite instruction. Follow the repo's `test_place` choice when applying
the test-audit skill. The nightly full run covers the rest.

Forge trusts its own Codex hooks for each turn it starts, so the guard runs even after a hook
changes. Codex runs no project hook in a project it doesn't trust, so Codex workers and readers
all refuse there until the human trusts it. Forge needs an exact trusted `[projects]` entry in
Codex's config for the project folder or its main checkout; a parent folder's entry does not
count, and the refusal and `forge doctor` name the entry to set. A project hook that isn't Forge's and that Codex doesn't trust stops every Codex turn;
ask the human to review it in Codex's /hooks, then run the command again.

When the worker changes between rounds of one item, the next `forge work` starts a fresh session
on the new worker with the whole brief and the latest review findings.

Each task and fix keeps the same worker chat for each tool until merge. Later rounds resume it
after model or effort changes, restarts, missing local records or a fresh worktree. Plan reads
keep their reader chat across rounds too. Forge starts a new chat only when the tool reports
the old chat gone or archived, another program keeps it held after one retry, or the item changes
tools, and says why in one line. A work round starts the new chat with the whole brief, as a cold
read does. Other resume errors stop the round and keep its chat.
Upgrade's sync commits earlier-release chat bindings in their owning work branches, without
accepting reader findings. It also recovers turn logs when local JSON is missing, moved spec
worktrees and workers on `forge/` branches. A landed spec's binding travels in the upgrade fix's existing notes.
Sync never waits for other items' runs: it leaves the chat of an item whose `forge work` or
`forge read` is running to that run, says so in one line, and refreshes everything else.
Sync writes every generated file first, then keeps chats. When it can't keep one (a run on an
earlier release holds it, its record has uncommitted edits, several worktrees hold a moved spec,
or Codex has no starting commit for a log-only spec read), it prints a warning that names the item,
the reason and the next step. It leaves that chat on this machine only, so run `forge read <slug>`
or `forge work <item>` on its own branch before you remove `.git/forge`.
Keep `.git/forge` until the upgrade finishes.

## Keeping work moving

Use `forge land <item>` for build, close, fix rounds and merge where agent merges are allowed;
otherwise it hands the ready pull request to the human. It replaces private landing and CI-wait
loops, with check waits and bounded fix rounds. In the Forge source repo, a named local item runs
with the Forge code in its own checkout, including before the release is published. Sync gives
the source repo's approval and Git hooks the checkout's Forge code too.
On new client repos, init and adoption set up approval and Git hooks to use the pinned
Forge release when the installed version is older. Worktrees with older hook files keep using the installed Forge.
Land waits for the pushed head's checks while
GitHub shows progress or a check is in progress, retrying unreadable or failed answers. It stops
waiting on green or failed checks, or after 30 minutes without progress when no check is queued or running.
Queued or running checks keep the command alive until they finish. Progress prints at most once every five minutes.
Any failed check ends the wait at once, even while other checks are queued or running.
At the no-progress limit, no decision is needed.
Run `forge land <item>` again to resume without restarting checks.
Known limits: land leaves out a teammate's Ready item that was closed on another laptop, so run
`git fetch origin` first and close both items on one laptop. The `forge land` line that close
prints after Ready can also leave out such an item. If the main checkout pins an older
Forge, land refuses each member after the combined test run: update the main checkout to the
default branch before you run land.
`FORGE_CHECKS_WAIT` keeps its explicit no-progress wait for running or missing checks.
Close, merge and land poll CI checks every 60 seconds. `FORGE_CHECKS_POLL` sets another interval
in seconds.
If GitHub fails to start the review check, close stops at once and says so. It does not wait again.
Push a new commit or reopen the pull request on GitHub, then run `forge close <item>`.
If Git cannot commit the item record or push the branch, close stops and tells you to
run `forge close <item>`. Close can commit a valid review saved by the earlier run
without running the reviewer again.
Land says which checks are still running, missing, or
unreadable. Close and merge also wait until queued or running checks finish.
With no running or queued checks, they wait at most ten minutes. When close or the runner
stops on an item, follow its refusal and the
[closing steps](close-reference.md), then run `forge land <item>` to continue it.
Never wrap `forge work` or `forge land` in a shell timeout. A forced kill cannot report an unfinished round or clean up its lock.
GitHub reads also retry unreadable answers and server errors three times, pausing for one,
two and four seconds. If GitHub still does not answer, rerun the command. Not-found and
permission refusals stop immediately; writes are never replayed by these read retries.
If the branch already has commits after the item's start, land goes straight to close unless
you give `--note "<text>"` while the item is idle to start a worker round with that guidance.
The note applies only to that round. A fix whose commits only add a carried idea
to `plans/ideas.md` (or are empty) is not built: land runs the build round and close refuses it
until real changes exist. Close
still stops for a pending question and gives open findings or failing tests a worker fix round.

## Keep CI fast

After approval (or `forge fix start`), the background runner starts ready parts and runs
`forge land <item>` automatically. Run `forge task start <KEY>/<TASK>` or `forge land <item>` by
hand only when a notice says the runner cannot, to continue a stopped item, or with `--note "<text>"`
to guide a round. Forge admits each worker round by machine capacity. Do not write shell queues or private
slot loops. `--note` takes one item and cannot be used with `--all`.
`forge work` queues work rounds across the machine, while reads and close reviews skip
that line. All runs wait for high load to fall and memory to recover. Busy local CI jobs reserve
cores from the budget until they finish. Close and worker tests share the separate test lane, except picker runs of five or fewer
test files, with one place per four available cores
(at least one), so no private slot loop is needed.

After close reports a merge conflict, `forge next` reports the conflict and points to
`forge work <item>`. When close aborts a conflicted merge, follow these steps in the item's worktree:

1. Rerun the merge command close printed. Resolve team-owned content and `forge.toml` first.
   Keep the team's notes outside Forge's blocks in shared files such as `AGENTS.md`; never take
   one side of a whole shared file blindly. Resolve the structure of shared Markdown, JSON and
   TOML files so sync can read them.
2. With the pinned Forge installed, run `forge sync` to regenerate Forge's own files and blocks.
   For merge-driver setup or drift, use `forge sync` or `forge doctor --fix`.
3. Reconcile story docs with their current approval and cold-read evidence, preserving the
   approved user-facing contract and both parts' builder changes. If that contract must change,
   use the story amendment and approval flow; do not invent or overwrite approval evidence.
4. Check the diff and remaining conflicts, stage only resolved paths with `git add <paths>`,
   and commit once every conflict is resolved. Then rerun `forge close <item>` or
   `forge land <item>`.

Starting is the claim: `forge story new`, `forge task start` and `forge fix start` push the
new branch to GitHub after committing its start. The author of that start commit is the person
who started the work; the board page and `forge board --json` show them next to the plan's
approver, refreshing GitHub's branches so existing checkouts see new claims. Git is the one
record. Git keeps a start tag pointing at the original commit, so its author survives squash
merges and work-branch cleanup. A retained fix start tag reserves its name even after its
branch is abandoned; another start says the name is taken and uses the next numbered name.
Close also publishes retained start commits when an earlier
start push failed. A second checkout's
task start names the person who already started that part on GitHub. A failed push says so
and leaves the work local: teammates cannot see that claim until its branch is pushed.

Use `forge assign <KEY> <login>` to give a story to a developer by GitHub username.
Use `forge assign <KEY/TASK> <login>` to give one part to a developer.
The command writes the story's `Owner:` line or the part's Developer cell.
It commits the plan on the story branch and pushes that branch.
If the story has no plan, the command refuses and says to plan it first.

After `git fetch origin`, `forge next` reads assignments from the remote story branch.
For that developer, it offers assigned ready parts first, then unassigned parts.
A part's Developer cell overrides the story's Owner.
The assigned developer's runner starts assigned parts. Only the story approver's runner starts
unassigned parts. If the approval has no GitHub login, Forge uses the approval commit's Git email.
If the approver changed that email, use `forge assign` to assign the part.
Someone else can start an assigned part. Task start names its assigned developer in a warning.
The board JSON carries `owner` for each story and part, including parts not started yet.
The lead can change assignments below For the builders without another approval.
After fetching, teammates can discover the published story before its first part merges.
If publishing its approval failed, the approved plan on the default branch after its first
part merges takes precedence over the story's initial published draft.
Next, start and both boards reconcile published assignments with local builder edits;
a locally changed assignment takes precedence, and conflicting other edits need reconciliation.
The plan's Owner line and Developer cells are the assignment records. There is no separate roster.

When running `forge task start` by hand, serialize start commands. When it refuses for overlapping
work or an unmet dependency, keep other ready work moving while that work finishes; the background
runner starts unblocked parts automatically after each merge. Retry a hand-run start only after its
dependency or overlap clears; follow other refusals' next actions instead of repeatedly retrying them.

## Hotspots

A worker or review notes problems outside its change as spotted items, which Forge keeps in
spotted records and nobody edits by hand. A spotted item never widens the change in hand,
except a bug that blocks it. Follow the first step from `forge next` before other ready fixes.
When it names a file that keeps breaking, start its fix command without asking the owner.
Problems noted before accepted client sign-off no longer count towards these lines.
When `forge next` says the latest scheduled run of the default branch failed, it names the
failed jobs and tests; start its fix command the same way, or follow the step it gives for the
fix already started.
For the full test run Forge knows (`full_suite_workflow`, or `forge.yml` in a CI-test repo), that first
line starts with `Needs you:`, and the board lists the run under Needs you until a later scheduled or
manual full run passes. The mark is for the owner; still start the fix without asking.

After two reviews (two blocked reviews for a fix), close stops for an open P0 or unmet approved
requirement unless the standing policy covers the lower required finding. Close, land and work show
the same question until the owner records a choice.
An older release's unanswered stop also waits for the owner.
Land prints the owner's question, open findings and failing checks, then exits with status 3
(needs a choice). It does not wait or send the worker back while the stop is unanswered.
Record the choice with
`forge close <item> --resolve <more|split|accept> --reason "<human's choice>"`.
Close saves the choice and returns while checks run. The runner resumes the item from the saved
choice. If you run Forge by hand, use the next command that close prints.
Land also prints open findings and failing checks when it stops for another reason or hands a
round to a session subagent.
More gives the worker one more round. After that review, close asks again if a P0 or required finding remains open.
Split creates one follow-up fix with
every open finding's title and file:line in its why and Done-when. Close records the fix on the
item, prints its name, and lets this item continue without those findings.
Accept puts every remaining finding of the latest review in Known issues as a follow-up with
the owner's reason. The next close still requires green checks and reviews any later work.
A stop that asks the owner needs a recorded choice with `forge close --resolve`.
A merge of the default branch or a clean review does not clear it. Close repeats the question.
Land runs at most one fix round, including across session handbacks. If findings, tests or checks
still need a worker, land stops.

For a user-facing change, before review round two, run the real flow once, without tests or stubs.
Add `Live run: <what you ran> - <what you saw>` to the commit's `Functional check:` paragraph.
Close copies that paragraph into the pull request and review. This request adds no check or refusal.

The stop rule: the coordinator lists each round's findings and asks the owner, whatever the scores.
The coordinator asks. The owner decides. The coordinator records the choice.
When a cold read or review loop stops and you must ask, ask the human the question it printed, in
its words, one item per question. It names the item and what it delivers, shows the open notes as one table ranked
by score (number, the problem and who it hits, Gain, Work, Harm, and what is proposed), and says
what each choice does; `forge next` prints it again for a stopped item. When a note
has no scores, as one saved before scores, the question lists the notes as plain lines instead.

Every update to the owner that lists notes or findings uses the same table, in the same order.
The coordinator follows the bar's outcome and never re-scores a note: a fix round for a note at the
bar, a disposition with the scores in its reason for one below it, and the stop rule above at a
stop. Approval and merge steps stay the owner's.

When two rounds in a row leave close's tests failing or the same P0 open, `forge work`
stops the item. It prints a
ready-to-ask question: what the item delivers, what is stuck, what the worker tried, and the
choices. Ask the owner exactly that question. Record the choice with
`forge close <item> --resolve <switch|same|narrow|split> --reason "<human's choice>"`, then
`forge work <item>`. Use `--resolve switch --tool <family>` to choose Claude, Codex or Antigravity
for the item's next rounds. Without `--tool`, Switch moves Claude to Codex, and Codex or Antigravity
to Claude. Close saves the choice and returns while checks run. `forge next` shows the builder.
Every choice buys one more round before Forge asks again.

At the cold-read round limit, Forge gives a Harm 4 or 5 note one more round if the previous round
had no such note. When the read ends, open story notes become must-prove checks and the plan
goes to approval. Specs and decisions keep their open notes as accepted risks.
An open high-harm stop from before the upgrade still waits for the owner's choice. Record it with
`forge read <KEY or spec or decision> --resolve <accept|more|split> --reason "<human's choice>"`.
More permits one more read round.
Accept keeps the notes with the owner's reason and permits approval or confirmation. Split
the plan as agreed before reading again.
For a review loop stopped by `forge land`, record the choice with the same `forge close --resolve`
command as a close stop.

When GitHub reports a clash during the check wait or refuses a merge because the branch is
behind or conflicting, `forge merge` retries close and merge once. A mergeable pull request
keeps its current head when the default branch has not moved. When GitHub refuses a branch
that fell behind during the merge, `forge merge` and `forge land` say so in one line,
run close again to merge the default branch and run the tests,
review and checks as close decides, then retry the merge. If that merge selects a different
Forge release, close finishes under that release before the original command continues.
A real conflict stops with close's existing resolution steps. Other GitHub refusals keep their
next action.
