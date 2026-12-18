## Adopt a live app

An app already in production joins Forge through one fix and one pull request the human merges.
Adopting changes no app code.

### Review setup before adoption

For a repo that Forge does not manage, run bare `forge init` in a terminal that can accept input.
This flow applies only when you give no setup flags.

Forge checks that the checkout is clean and current. It checks for an adoption branch and
`forge.toml` before it asks questions or reads GitHub settings.

Forge shows suggestions for the test command, agent tools, builders, merge mode, and main branch.
It names each source. The test command comes from a declared test script. The tool choice uses
Forge's defaults and sign-in checks. The main branch comes from Git. Adoption uses human merge mode.

GitHub supplies the Actions status and required checks. Forge reads interface paths from the repo.

Review the values. Press `y` to keep them, or press `e` to edit a value. Forge lists the editable
values. Select one, enter its new value, and review the list again. If you edit agent tools, Forge
sets the builder to that tool choice's default. The main branch and human merge mode stay fixed.

Forge asks only for answers it cannot read from the repo or GitHub. It asks if GitHub Actions run
and which checks they require. It asks for the test command and interface paths. It asks who
approves plans and who merges pull requests.

Enter `none` when no interface paths exist. A verified empty check list means that no checks are
required. Forge keeps the checks it adds when Actions run. If a GitHub lookup fails or is
incomplete, Forge leaves that answer open. Type a person's name or role for the approver and
merger. The optional `--never-touch` flag keeps its default.

Before it writes to the repo, Forge says that it will make one local commit on `fix/adopt-forge`
and that `forge close adopt-forge` is the next step. Forge does not push the commit. Press `y` to
continue. Press `n`, `c`, or Ctrl+C to cancel. Cancellation or end of input before confirmation
leaves the repo unchanged.

If you give any setup flag, Forge does not start this prompt flow. A partial flag set, such as
`--tools antigravity` alone, lists the missing flags. Complete explicit flags run without prompts.
New repos use the new-repo setup flow.

When initializing an existing repo, answer "Does this repo run GitHub Actions?" from the repo's
settings: `gh api repos/{owner}/{repo}/actions/permissions` gives `enabled`. Ask the human only
if the settings do not answer it. Pass
`--actions yes` or `--actions no`; omit `--checks` when the answer is no.
With Actions, adoption adds `tests` and `forge-pr-check` to the named checks.
For an earlier-adopted repo with only `forge-pr-check` and no explicit `test_place`,
doctor warns that close runs tests on this machine. Set `checks = ["forge-pr-check", "tests"]`
in a fix whose Done-when names `forge.toml`, then run `forge sync`. Doctor and sync
keep existing settings until that fix changes them. An explicit `test_place` keeps its value.

1. Follow [App constitution](SKILL.md#app-constitution) for both interview halves together. Ask only what
   the code cannot answer, and record the stack the code already uses.
2. Write the codebase report in `docs/context/codebase.md`: the stack and how to run it; the tests
   and the areas they don't cover; the CI workflows and the checks branch protection requires; what
   a merge triggers; branch rules and reviewers; the hook tools already in use; secret files and
   variables by name only, never their values; where personal data lives; the migration tool; and
   the danger zones.
3. Mark as danger zones the most-changed, most-reverted and most-hotfixed files in git history. A
   story that touches one names it under Risks.
4. List the open pull requests and branches in the report, so a story's plan avoids colliding with
   a teammate's work.
5. Link or import the repo's existing decision records and design docs as Forge decisions:
   `forge decision new <slug>`, the original linked or copied unchanged under the line
   `Imported from <path>.` Don't rewrite them.
6. Read the review comments of about the last 100 merged pull requests. Each rule reviewers enforce
   repeatedly becomes a House rule citing the pull requests it came from.
7. Check who approves stories, who merges pull requests, and what must never be touched.
   Use the answers from `forge init`. Ask only the remaining questions, one at a time, with options.
8. Write the answers and the reviewers' rules under `## House rules` in AGENTS.md, outside Forge's
   block. The repo's own rules win where they differ from Forge's default-stack conventions.
   A rule every review must follow, such as which tests a kind of change needs, goes under
   `## Review rules` in AGENTS.md, outside Forge's block: every review reads that section from the
   default branch and follows it.
   A repo keeps its rules in AGENTS.md only: forge sync moves a CLAUDE.md's own lines into
   AGENTS.md, outside Forge's block, and deletes CLAUDE.md, since Claude Code reads AGENTS.md itself.
9. Propose a `fast_test` for the repo: its own test command, keeping its configuration and setup,
   with the test tool's built-in changed-only option and `{base}` (for example
   `vitest --changed {base}` or `jest --changedSince {base}`). Once the human agrees, start a
   settings fix whose `--done` names `forge.toml` to set it. For pytest repos, propose
   `forge test --pytest {base}`: Forge runs this picker outside the project, keeping the repo's
   full `test` command and narrows pytest to changed and module-related test files. Use the
   repo's Python runner for `test`; keep Forge outside the project, and keep lint and other
   checks in `test`.
   During adoption review, name the repo's cheap whole-repo checks that read shared files without
   imports, such as rule checks, file inventories and configuration checks: changed-only selection
   can miss them. Include their pytest files or node IDs in Python `always_test`, or their commands
   beside changed-test selection in TypeScript `fast_test`, through a settings fix whose `--done` names `forge.toml` after
   the human agrees. Keep `test` as the full suite. New repos get this review at setup; existing
   adopted repos get this guidance on upgrade and sync, with settings changed only through that fix.
   When the pull request has a separate browser job, use this setup.
   Keep browser tests and each screen's rendered check in the full test command and nightly
   full run, outside `fast_test`, including shared-settings changes.
   Pull request CI runs the desktop Playwright project. Nightly runs all projects.
   The pytest picker retains non-pytest steps from `test`. It does not filter out browser steps.
   For a combined Python/browser command, use a separate non-browser `fast_test` through an
   owner's settings fix whose `--done` names `forge.toml`. For example, with `test = "uv run pytest -q && npx playwright test"`,
   use `fast_test = "uv run pytest -q"`. This runs all Python tests on pull requests and keeps
   browser tests in a separate desktop Playwright job, with all projects nightly. Keep any required install, lint, type-check and setup steps too.
   For changed-only Python selection, adapt the app's script to accept a base and omit browser
   steps. Do not use `forge test --pytest {base}` alone to exclude them.
   Forge writes no `fast_test` by itself.
   Client CI caches npm downloads and the default pnpm stores by the root lockfile and enables
   uv's package cache. It keeps the app's own pnpm setup and version.
   New starter Dockerfiles collect all package manifests in a separate stage, then install from
   those manifests and frozen lockfiles before the build stage copies source. The dependency
   layer supports added or removed workspace packages and keeps `.npmrc` outside the image.
   Sync updates existing repos' workflows, but
   keeps app Dockerfiles unchanged. Update an existing app's Dockerfile through its own fix.
   Cache packages and image layers only, never a test database. The generated workflow has
   no image-build job; image-layer reuse needs the app's existing image builder and its cache.

   New repos leave `fast_test` unset, except a new starter, whose init writes one for its own script
   when it ships `scripts/affected.mjs`.
   Init uses `node scripts/test.mjs` for full runs and `node scripts/test.mjs {base}`
   for changes. In a new TypeScript starter, both commands also include `--group {group}/{groups}`.
   The Python starter accepts a base in `node scripts/test.mjs <base>`; `--list` prints commands
   without running them. API changes select API types, ruff, mypy, import checks and all API
   tests, since HTTP tests have no import graph. Web and library changes select ESLint, the
   TypeScript build and changed Vitest tests. A base-argument run excludes browser tests and
   their installation, even when shared configuration selects all other tests.
   A no-base run includes the full browser suite nightly.
   Existing apps keep their scripts on upgrade and sync; ask before
   adding this selection to them.
   The TypeScript starter uses Nx to name affected
   parts and run their lint, typecheck and tests; `--list <base>` prints the commands.
   New test files in an affected library also run when it has no Nx test target.
   If close cannot read a check name from GitHub, it reports the missing name.
   Retry `forge close <item>` after GitHub returns check data.
   Existing apps keep their scripts and settings on upgrade and sync. Ask before adding these
   targets and scripts to an existing app or changing its `forge.toml` (in a settings fix whose `--done` names `forge.toml`).
   When `fast_test` is missing, `forge doctor` and `forge upgrade` print one suggested
   `fast_test` line: Python gets `forge test --pytest {base}`; vitest and jest keep the
   repo's own install and runner, adding `--changed {base}` or `--changedSince {base}`
   and `--passWithNoTests`. Mixed repos get one part per kind. The Python picker skips
   the JavaScript test runners, checks and installation steps, including when shared Python
   inputs require all Python tests; the suggested Node part installs first and runs its checks
   once. Forge's generated optional-package wrapper is kept around the Node suggestion.
   `npm exec` keeps its own options before `--` and its runner after it so npm forwards
   the changed-file flags. Go, Rust, Java, .NET
   and Ruby get no suggestion. Check the suggestion against the repo's setup before
   agreeing to it; other shell flows need the agent to adapt the command.
   For a combined script, `forge doctor`, `forge upgrade` and adoption print one line
   that names the script and suggest no command; you write the command. Keep every step the
   tests need, in the order the script runs them, including any step that runs after the
   tests. Limit only the unit-test steps to the changed code with the runner's own option and
   `{base}`, for example `vitest run --changed {base}` or `jest --changedSince {base}`; npm
   passes `--` options only to the last command of a script. Keep the browser-test steps because
   the pull request check also runs `fast_test`. Keep the setup a script runs before or
   after itself (`pre` and `post` scripts). Run the command once with `{base}` set to the
   default branch. Tell the owner that changed-only selection follows imports, so API tests
   that reach the code only through a URL run only in the full test run. Then ask the owner,
   and set it in `forge.toml` through a settings fix whose `--done` names `forge.toml`. Forge never changes the setting itself.
   A fast test that runs in pull request CI must include the tests that import the changed source
   files, split across the test groups: for example `vitest related`, `vitest run --changed {base}`,
   `jest --findRelatedTests` or `jest --changedSince {base}`, or the Python picker.
   A script that runs only the changed test files must not be the pull request check: unchanged
   tests that import a changed source file are skipped, fail on the main branch and block every
   other close.
   A local fast test may stay smaller, because a central file can select hundreds of tests.
   A test that reaches the code over HTTP or by running a program is caught only by the full run,
   which stays nightly.

10. When the repo has a Dockerfile, write `services.toml` as the [deploy rules](SKILL.md#mainline-deploy) in the guide say, get the human's confirmation, and add it to the adoption fix.

On a live app, every story and fix also follows these:

- Before changing code no test covers, first add a test that pins today's behaviour.
- Migrations work with the previous release still running: expand, then contract. Add a new table or column before code uses it. Keep the old table or column for two releases, and remove it only when no live release uses it.
- Close checks only migrations added by the change, and skips the check in a prototype repo with no live release. A migration that drops or renames a table or column, or changes a column's type, needs a `-- Contract: ...` line in Prisma SQL or a `# Contract: ...` line in Alembic Python. The line explains why the live release no longer reads the table or column; close allows it when the line is present, and review reads the explanation.
- A change users would notice ships behind the team's own feature flags.
- No production credentials on this machine; never ask for them.
