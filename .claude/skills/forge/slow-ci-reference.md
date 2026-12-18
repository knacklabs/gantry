## Keep CI fast

- Run one `forge land` command for Ready items together. Direct merges take turns.
- Do not rerun close while checks are queued. This saves duplicate check waits.
- Do not merge main by hand just before a merge. This saves another CI run.

To land a chosen set, run `forge land <item> <item> ...`. Forge works on those items.
With human merges, land lists the ready pull requests for the owner to merge.
Use `forge land --all` in place of a hand-made
merge lane. It takes every task and fix whose
status is reviewing, fixing, waiting for checks or ready, and leaves out, by name, one still with
its builder, one already merged and one another command works on. It starts them oldest first,
several at a time up to this machine's agent places, and merges each one when it passes.
A child that waits only for GitHub checks releases its place so another close can start.
It takes a place again before it continues. Queued checks keep their place to limit new CI work.
A stacked
fix follows its base even when its start date is earlier. Where Forge merges, it waits for its
base to merge, including a base whose builder or another command still works on it. If the base
stops, the stacked fix stops with it. A base outside the run must merge before the stacked fix
can enter close. Among changes whose bases are ready, the oldest starts first. A change
not yet ready that changes a file an older change in the run also changes waits until that one
merges or stops. Forge's own `plans/spotted.json` and `.factory/` files never count.

Before each direct merge, Forge fetches the default branch. If it moved, a repo that tests in CI
can reuse the pull request's passing checks. Forge checks that the trees combine cleanly and that
the incoming changes leave the item's files and shared test inputs alone. When `.forge/database-tests.toml`
is present, Forge also refreshes checks if incoming changes touch a database test group already
selected by the pull request. For a single pytest
command with Forge's picker or no fast test command, it also checks for changes to related tests
and Python files those tests name. GitHub can still require the pull request branch to be up to date.

When a catch-up needs fresh checks, Forge combines the changes. A repo that tests locally runs
its local test command before Forge pushes. A repo that tests in CI gets checks on the updated
pull request. After they pass, retry the merge. If the tests fail, fix the failure and close the
item again.

When GitHub requires a merge queue, Forge checks the pull request, adds it to the queue and
returns. Run the same command again to see if GitHub merged it. If GitHub removed it after
checks failed, open the pull request timeline to see the failure. Fix it, then close the item
again. GitHub's queue tests each change before it merges.

If an older Forge release left a draft merge-train pull request open, close it on GitHub.
The draft's branch starts with `forge-merge-train/`.
Use `forge land --all` or name the items to resume with individual checks.

Only one run works in a repo at a time. When two closes in the run collide on git's ref lock while fetching,
the run starts that change again once and says so. A failed CI check gets one fix round on
that change's builder thread, then close runs again. Other worker or owner stops affect only
that change, and the others go on. The summary lists GitHub's queued pull requests when there are any.
The run ends with `Merged (n): ... · Ready to merge (n): ... · Needs
you (n): ...` (it reports Merged only when the pull request merged), then each stopped change with its reason and next step: `forge land <item>` for
its next run, or, for a stopped change, close's own question and next step, which only the owner
answers. Close waits for the owner's recorded choice. A failed
CI job gets one retry before the fix round only for runner loss, cancellation or timeout.
If CI still fails after the fix round, the change stops with its reason.
Forge's review check follows review recovery instead. Where a human merges, the run closes
every change, holds none and merges none, and lists the ready ones oldest first, with stacked fixes after their bases,
with their pull request links: merge them
in that order.

## When CI is over 10 minutes

Close reports the slowest run among a pull request's last five pushes: elapsed time, runner
minutes, slowest job and available stages (runner wait, setup, selection, tests and reruns).
It names groups over the fixed 10-minute budget. For failed checks it counts ended jobs and
says how many were still running. Doctor warns when the median time of the last 20 merged
pull requests exceeds 10 minutes. The warning never blocks a merge. Nothing is stored and
the board does not change. Open the slowest job with `gh run view` before choosing a fix.
Start with the largest measured cost:

1. Upgrade to the record-commit rerun fix to remove repeated runs caused only by Forge records.
   Keep runs that test changed code or a changed base.
2. Run the desktop Playwright project on pull requests and all projects nightly through the full
   command, including each screen's rendered check. Keep browser tests outside `fast_test`
   when the pull request already has a separate browser job.
3. Keep test setup and helpers from importing the app entry or the whole app. Preserve real
   import dependencies: never drop changed files from related selection or replace them with
   area names. Keep a table of slow tests and their input paths; run them for changed inputs on
   pull requests and always nightly. Tests starting scripts name their inputs and are selected
   explicitly when those inputs change. Use `**/<file>` excludes in Vitest config `exclude`, not
   `--exclude`, which related and per-project runs can ignore. Run each file once per job:
   a project run whole is excluded from related selection, while other projects' related files
   still run. Test the whole document-only CI wrapper and inner picker chain, including executable
   documents and contract inputs. Picker tests set both `FORGE_GROUP` and `FORGE_GROUPS` themselves.
4. Run files in parallel before splitting runtimes. Check built-in isolation first: Vitest's
   default `isolate: true` and Cloudflare's pool give each file its own worker, Miniflare and
   temporary storage. Bound `maxWorkers`; use one worker per slot core in CI, capped across all
   processes by cores and measured peak memory, including temporary storage. Each file owns its
   data. Repair global resets before making a suite serial: await queued jobs, `waitUntil` work,
   alarms and Durable Objects after timeouts before `beforeEach` resets only that file's data.
   Never hide leftover work with ignored inserts, upserts, random keys, blind retries or serial
   files. Timing bounds sit between good and bad cases with room for load; worker-count changes
   need one parallel run of timing tests as proof.
5. Small changes use one group only when the change command has an explicit `{groups}` count
   and neither test command has a fixed shard count. Automatic pytest-split without these
   placeholders keeps all groups. The small-change limit is five code files, with no lockfile,
   shared settings, workflow or Forge selection-script change. Larger changes use all groups.
   A `fast_test` with `--testNamePattern`, `--grep`, `-t` or `-g` keeps all groups. Forge does not
   see Vitest's `--test-name-pattern` spelling or a name filter set in the Vitest config: the change
   can run one group while the filter skips changed tests, so use `--testNamePattern`. In a
   settings fix whose `--done` names `forge.toml`, set `groups` to the number of fast runner slots
   reserved for tests. Give each self-hosted slot its
   own CPU set, memory share and enough cores for the job's worker limit. Use memory-backed
   temporary storage only when that slot has room.
6. Preinstall git, Python 3.11, uv, Node, the pinned package manager and Docker in the runner
   image, and keep a warm package store. Do not cache `node_modules` or Playwright browsers.
   Avoid burstable cloud machines such as AWS t2 and t3 for steady tests: exhausted CPU credits
   slow them down. Prefer fixed-performance machines. Look for high `st` (steal time) in `top`
   or `vmstat` while tests run to spot CPU contention. Before removing a runner machine, add
   replacement capacity or move its label. Forge says likely missing runner only after a check
   has waited five minutes.

New repos get these rules at setup; existing repos get the guide on upgrade and sync, which
preserve their own scripts and settings. Ask the owner before changing those through a fix (with `--done` naming `forge.toml` when changing `forge.toml`).
For browser selection and parallel API files, copy the matching starter's `scripts/test.mjs`
changes; for TypeScript also adapt its API Vitest config, tests and helpers for file-owned data.

### Starter browser tests and parallel groups

New TypeScript and Python starter apps run browser tests and install the browser only in the
full run. The TypeScript starter runs API test files in parallel. Upgrades keep existing apps'
test scripts. To adopt the change in an existing app, get the owner's agreement and copy the
matching starter's `scripts/test.mjs` in a fix. For TypeScript, also copy the API Vitest config
and adapt the API test fixtures to keep their data independent.
New TypeScript starter apps balance Vitest groups using file times in `test-timings.json`.
Files without times still run. Each group prints its elapsed time and sets up its own test
stack. Run `node scripts/test.mjs --timings` locally to refresh the file, then commit it
through a fix. The refresh runs the full suite and needs Docker. CI does not refresh the file.
Existing apps keep their test scripts and settings on upgrade. With the owner's agreement,
copy the TypeScript starter's `scripts/test.mjs`, `scripts/test-groups.mjs` and
`scripts/timed-sequencer.mjs` and its `.d.mts` type declaration through a fix.
Register the sequencer in each grouped Vitest
config and keep the script's file count check before passing `--shard`. This limits the shard
count to the files found for each run and reports an error when a run finds no files.
Add `--group {group}/{groups}` to both `test` and `fast_test` in the settings fix, then run
the refresh command to create the timings file.
Forge chooses each job's groups from its own command. The `forge test --pytest` picker
splits the underlying `test` command.

For time-based Vitest groups in an existing app, use an owner-agreed fix: copy the TypeScript
starter's `scripts/test-groups.mjs` and `scripts/timed-sequencer.mjs`, register
`sequence: { sequencer }` in each grouped Vitest config and copy `scripts/test.mjs`'s `--group`
handling. Count each run's files before passing `--shard`: use no more groups than files,
skip only the current Vitest invocation when the job's group exceeds that count.
Continue with the job's other test runs. Fail clearly for zero files, and place files only
across groups in use so none is empty. Give every group its own setup. Put `{group}` and
`{groups}` in `test` and `fast_test` through a settings fix whose `--done` names `forge.toml`. Add a refresh command that writes
`test-timings.json` from Vitest's JSON report; commit the file through a fix. No CI job refreshes
times or opens a pull request. Python pytest groups keep their split by recorded time.

### Small pytest selections

Set `test_select = "small"` only through a settings fix whose `--done` names `forge.toml`,
with the owner's agreement and a nightly full run in place. On close and pull requests, the
pytest picker runs changed test files, tests named in the Proof list, and basic tests from
`always_test` and `.forge/always-tests.txt`. Pull requests use one group when the recorded times
in `.test_durations` put the selection under eight minutes. They keep the normal groups at eight
minutes or more, or when an estimate is unavailable. New repos get this rule at init. Existing
repos get it on upgrade and sync. A command with a fixed shard count keeps its groups.
Use `--splits {groups}` for a hand-written pytest split command.
This setting affects only Forge's pytest picker, including `fast_test = "forge test --pytest {base}"`.
Other `fast_test` commands and full runs keep their existing behavior. If the repo sets
`full_suite_workflow`, make sure that workflow has a nightly schedule before choosing `small`.
Setup steps such as `uv sync` and `npm ci` keep their arguments; no filenames are appended.
Forge's initial optional-package Node command uses the same selection once an app adds
`package.json`; with no package it still runs nothing.
Go and other runners run the full test command. Compound npm scripts also keep their full
command because arguments cannot select each runner inside them; `forge doctor`, `forge upgrade`
and adoption name such a script, and step 9 of [Adopt a live app](adopt-reference.md) says how to write the command.
Set `fast_test` in a settings fix whose `--done` names `forge.toml` for a different selection. Supported runners with no related tests run none locally. A red CI still sends
the item back to the worker.

### Parallel test groups

Set `groups = 4` in `forge.toml` to run four parallel jobs with any test runner. Each job runs its
share of the tests related to the pull request. In the same settings fix, put `{group}` and
`{groups}` in the `test` or `fast_test` command where the runner expects its shard number and total,
for example `vitest run --shard={group}/{groups}`. The fix's `--done` names `forge.toml`.
Forge fills these values per job and uses `1` for both outside CI. For a direct pytest command
with pytest-split, Forge adds the split options automatically.

The pull request job uses `fast_test` when set, or `test` otherwise. The nightly job uses `test`.
When `groups` exceeds 1 and the command has no `{group}` placeholder or automatic pytest split,
Forge uses one group. `forge doctor` and the generated workflow each show one warning. Add the
runner's shard options in a settings fix whose `--done` names `forge.toml` to use more groups.

### Fast checks and always-run pytest files

To include fast checks or a wider selection, set `fast_test` in `forge.toml` (in a settings fix whose `--done` names `forge.toml`), with
`{base}` standing for the merge base with the default branch.
Tests that check the whole repo, such as rules over every test file, name no changed file, so
the pytest picker never picks them by default. List them in `always_test` in
`forge.toml` (in a settings fix whose `--done` names `forge.toml`), as test files or pytest node IDs such as
`tests/test_rules.py::test_1_rules`; it is empty by default. With the pytest picker, close runs
them on every change that includes code or settings, beside the tests it picks. Docs-only changes
skip these tests too.
Forge passes each entry to pytest, so it runs even outside the paths `test` names. In a grouped
run, pytest-split assigns each entry to one group; the other groups do not fail because they did
not run it. A missing file or node still fails. In a grouped run, a mark or `-k` filter that
removes an entry is not reported as missing. In a one-group run, an entry that runs no test, for
example because `-k` deselects it, still fails the run.

Close refuses a removed check together with other changes. Land the removal in its
own fix whose `--done` names `forge.toml` and that changes only `checks`, `test_place` and the generated workflow from
`forge sync`. The refusal names each removed check. Merge then waits for the checks
that the branch and default branch share. Added checks keep their usual checks.

### Related database tests on pull requests

When a client's pull request command skips database tests, declare the database test groups in
`.forge/database-tests.toml` and run `forge sync`. Each `[[groups]]` entry names a unique `name`,
non-empty `tests` and `source` path lists, optional `shared` paths (schema, migrations or fixtures),
and the `command` that prepares its temporary database and runs only that group:

```toml
[[groups]]
name = "conversations"
tests = ["apps/api/test/conversations*.db.test.ts"]
source = ["apps/api/src/conversations/**"]
shared = ["prisma/schema.prisma", "prisma/migrations/**"]
command = "devtools/scripts/test-db.sh --workspace api apps/api/test/conversations.db.test.ts"
```

On Linux runners Forge executes each group's `command` with `bash -e -o pipefail`. If a command
starts and stops a temporary database inline, register cleanup with `trap '<cleanup>' EXIT` (or use
a launcher script with `set -euo pipefail` and an `EXIT` trap) so cleanup always runs without hiding
a failing test's exit status.

Forge syncs `.forge/pr-database.py` and adds a conditional `database-tests` job to
`.github/workflows/forge.yml` using the configured test runner (never moved by docs-test routing)
with read-only permissions and the full suite's toolchain setup. Pull requests select from the
base-to-head diff (matching both old and new paths for moves) and run against the combined checkout.
Merge queue candidates check out `merge_group.head_sha` and require a valid `merge_group.base_sha`
ancestor. Unrelated changes skip `database-tests` before it claims a runner. A missing or invalid
list, failed selection, or a failed, skipped, cancelled or missing result for selected groups blocks
the required `tests` check. The full run on the default branch still runs the client's full command.

Run selected groups in sequence with one temporary Postgres instance at a time and at most two test
workers on a Linux runner with Docker. Budget 4 vCPUs and 16 GiB of RAM per concurrent job as a
starting point, and measure peak memory for the job and database together before lowering the
client's runner size. New CI repos can place `.forge/database-tests.toml` before `forge init` to
include it in the first commit; existing repos can commit it on the default branch or add it and run
`forge sync` on an upgrade branch. Shipped TypeScript and Python starters already run their
database-backed API tests through their normal check and need no separate list.

## Faster checks for an existing app

### TypeScript 7

In the root `package.json`, set `typescript` to `npm:@typescript/typescript6@6.0.2` and add
`@typescript/native` as `npm:typescript@7.0.2`. The alias keeps TypeScript 6 available to tools that
need its programming interface; app type checks and builds use TypeScript 7. Remove `baseUrl` from
the app and UI TypeScript configs. Check that the API build still emits decorator metadata, then
run the app's type checks, build and tests.

### Oxlint

Replace ESLint with `.oxlintrc.json`, `oxlint` and a matching `oxlint-tsgolint` version. Turn on all
seven rule categories as errors and set `options.typeAware` to true. Keep the native plugins and
custom rules the app needs. In an Nx app, use Nx 23.2 or later and register `@nx/oxlint`'s boundary
plugin so the existing module rules still run. Move the shared-format, React and import rules to
Oxlint's rule format. Put a one-line reason beside every rule that is off. Change lint commands in
root scripts and project targets to run `oxlint`.

### Testing rules

Pin `@interfere/landmines` to exactly `0.1.0` in the root `package.json`. In `.oxlintrc.json`, add
`{"name":"landmines-testing","specifier":"@interfere/landmines/testing"}` to `jsPlugins`; register
no other plugin from that package. Turn on
`no-test-doubles`, `strict-msw`, `no-fixed-sleep`, `no-unsignaled-poll` and `no-flake-masking` as
errors. Use Oxlint 1.81 or later and Node 22.18 or later. Fix tests that fail these rules. If a rule
cannot be fixed, use its supported per-file allowance with a reason and the exact number of allowed
cases.
