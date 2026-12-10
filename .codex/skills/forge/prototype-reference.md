## Mainline Deploy

Mainline Deploy is available to install through the organization's plugin catalog. Do not assume
that the plugin and MCP are installed or that the user is signed in.
Use Mainline Deploy only when the user explicitly requests deployment. First check whether it is
installed in the current host. If it is missing, use the organization's plugin catalog and the
host's installation flow. Do not invent an installation command or marketplace address.
Then follow the Mainline Deploy skill. Check OAuth sign-in and have the user complete it if needed.
Wait for successful authentication before deployment. Installation alone does not mean the user is signed in.
Deploy only the requested app to the requested environment. A build, fix, merge, ship/land request,
successful test or review, demo preparation, or Forge next step does not by itself authorize deployment.
Do not install Mainline or start OAuth sign-in for those requests. An explicit request such as
"deploy this to staging" or "publish this on Mainline" needs no separate routine deployment approval.

Our deploy platform reads `services.toml` at the repo root: one `[[service]]` per service,
with `name`, `dockerfile`, `port`, `health`, `expose` (`main`, `subdomain` or `internal`) and,
when needed, `subdomain` and `command`, and `mcp` with the path of the service's MCP server;
deploy.md in Forge's conventions has the details.
Close refuses a list that names a Dockerfile the branch does not have or does not have
exactly one `main` service. When a client repo has a Dockerfile and no `services.toml`, write
it before the first deployment the owner asks for: one service per Dockerfile the app runs,
the port from its `EXPOSE` line and the health path from the code. Show it to the owner and
ask with options: confirm it, or change a service's exposure. Then merge it in a fix. The
owner picks the main subdomain on the platform, so the list does not hold it.
In a starter app, the API service has mcp = "/mcp".

The first deployment that the owner asks for in a client repo is its deploy setup, and that
request is the explicit request above. Follow the installed Mainline Deploy skill in this
order, and skip a step that is already done:

1. Have the owner sign in in the browser with Google or GitHub, and wait until the sign-in
   succeeds.
2. Connect the client GitHub repository.
3. Read `services.toml`. When the repo has none, write it as the paragraph above says and get
   the owner's confirmation.
4. Set the main subdomain that the owner picks.
5. Set each variable that `.env.example` names, with the values the owner gives, except the
   ones that the platform provides, such as `DATABASE_URL`.
6. Deploy dev, and wait until dev reports healthy. Always deploy dev first.

After the setup, do not deploy. Mainline deploys dev at each merge to the default branch and
a preview for each pull request. These deploys are Mainline's, not an agent's, and need no
request. Production changes only when a person presses Promote in Mainline. Never deploy or
promote production, also when the owner asks: tell them to press Promote in Mainline. When
the owner asks for another deployment after the setup, tell them that Mainline deploys dev at
the next merge.

## Prototype

New clients get these steps at init; existing clients get the same guide after upgrade and sync.

In a new client repo, follow the FDE route: start with discovery of the customer's job,
workaround, cost, people, frequency and evidence. Then write the prototype plan: record types
with their fields in `docs/product/BRIEF.md`, the Roles table and architecture choices in
`docs/product/CONSTITUTION.md`, one link to the design in the BRIEF, and the demo steps.
The design can be made through Forge or separately; the BRIEF holds one link to it.
When the research page has a `Chosen prototype` part, the plan's demo steps come from the newest `Chosen prototype` part, the task first.
Each demo step is one Done-when item in the plan, with the client's business task first and
basic screens (sign-in, members, settings) last. Create the plan record with
`forge decision new prototype-plan`.
Run `forge decision accept prototype-plan --by "<name>"` once, then build.
This replaces separate canvas, working-build, constitution and architecture-record approvals.
The approval before the prototype needs neither a saved design nor a personal-data answer.
Right after approval, build every record type in the plan with `forge task feature`, with the Roles table and without more questions.
For each record type whose row differs from the command's default (member view, create), edit that feature's one `definePermissions` call.
Build the screens in the client's design, demo the prototype and obtain the customer's named sign-off;
then create stories. Use prototype fixes before sign-off. The
salesperson can be the FDE at first;
the developer takes over with `docs/product/DISCOVERY.md`, `docs/product/BRIEF.md` and the customer
call script. The design comes first. Use the app's existing design; if it has none, draft one on
a design canvas from the client's brand, or use a neutral design when there is no brand.
Every API a person uses gets its screen in the client's design, built by the agent with the API,
with no need to ask. Webhooks, endpoints only agents or systems call, and background jobs get none.
Build the prototype on the starter app. Build the basic screens first, in the client's design;
the starter has none, and has a `Project` API. Rename or remove the `Project` placeholder.
The app's approved sign-in answer, spec or decision decides which basic screens exist and what they hold; for another method, such as one-time codes or company sign-in, do not build the password screens.
Build the business screens next. The demo opens on the client's business task; show the basic
screens last.
Push back when a requested feature does not serve the problem card: explain why and
offer to note it for after sign-off. Keep the same app as it grows into production.

### Removing a feature

When a person asks to remove a feature, run `forge start "Remove the <feature> feature"`; the
removal is the part's work. A plan that removes a feature names its plural and these steps, in
order: confirm the record type with the person if the words are unclear; in a starter app, run
`forge task feature-check <plural>` first, and if it names a feature that uses this one, stop,
tell the person and ask which feature to change first; work through the fixed list for the
stack; run the check until it prints that nothing points at the feature; update
`docs/product/BRIEF.md` (the record type), the Roles table row and any demo step that uses the
feature; run the app's own tests; commit as one change. In a sample-data prototype
(`sample_data = true`), the proof is the app's build and the look check (walk each demo step in a
browser), not automated tests.

The fixed list, TypeScript. Delete: `libs/<plural>/` and `apps/api/test/<plural>.e2e-spec.ts`.
Edit: the import and the entry in `apps/api/src/app.module.ts`; the dependency in
`apps/api/package.json`; the reference in `apps/api/tsconfig.json`; the `scope:<plural>` line in
`.oxlintrc.json` (or `eslint.config.mjs` if the app uses ESLint); the two `dist` names in
`scripts/test-build.mjs`; the feature's importer
blocks and the app's dependency lines in `pnpm-lock.yaml`; the calls to the removed feature's API
in `apps/api/test/database.e2e-spec.ts` (the starter's `projects` calls `/api/v1/projects` there,
and the check lists those calls). Keep: the Prisma schema file, the migration folder, the name in
`base.prisma`, the relation lines in `Account` and `Organisation` and the catalog entry in
`apps/api/test/database.e2e-spec.ts`.

The fixed list, Python. Delete: `routes.py`, `service.py`, `tools.py` and `permissions.py` in
`apps/api/app/<module>/`, `apps/api/tests/test_<module>.py` and `libs/<plural>/`. Edit: cut
`apps/api/app/<module>/__init__.py` to one line that imports `models` (the starter's entry file
imports `routes`, `service` and `tools`, and the check lists those imports until they are gone);
remove the two lines in `apps/api/app/main.py`; remove the path in the root `package.json`
`typecheck`; remove the importer in `pnpm-lock.yaml`; change the calls to the removed feature's
API in `apps/api/tests/test_module_schemas.py` (the starter's `projects` creates and reads a row
through its API there, and the check lists those calls); then run `corepack pnpm run api-types`
before the last check, because the shared API types still name the removed routes. Keep:
`models.py` and every file in the module that `models.py` imports, the Alembic revision, `import
app.<module>` in `migrations/env.py`, the `<plural> internals` contract and the schema inventory
lines in `apps/api/tests/test_module_schemas.py`.

In the client's own files, remove its screens, menu entries, routes, API calls and demo loader
lines.

Other cases: a database test that calls the removed feature's API is changed to create its row
another way; the starter's own `projects` feature has such calls. The starter's tests for agent
tools and agent access name `projects_*` tools and `/api/v1/agent-tools/projects`; the check
lists them. Examples in the starter's own text (the auth response example and the page path
example name `projects`) are listed as leftovers when `projects` is removed; change the word in
them. If the check says it could not find the data model, search for that model's calls by hand
and tell the person. A feature not made by the build step: use the same list for what exists,
then the check. An app that is not a starter app: skip the check, search the code for the
feature's name and run the app's own build and tests.

Data rule: the table, every row in it and the feature's existing change history stay; write no
drop migration in this change; a later drop follows the database skill and the deploy guide as
they are.

If the prototype holds only made-up data and has no back end, ask the person, then start a
settings fix whose `--done` names `forge.toml` to set `sample_data = true`. A sign-off record does not turn sample mode
on. Forge skips tests and CI while the setting is on; walk the demo steps in a browser.
Real data or a back end keeps tests from day one.
After sign-off, `forge next` shows setting up tests as the first step. Start a settings fix whose
`--done` names `forge.toml` to set the test command and CI checks as needed and turn off `sample_data`. In the same fix, list the
prototype's screens in the app's browser tests with `checkScreen` from `.forge/design/render-check.mjs`,
so the rendered check starts with the first tests. Close blocks that fix until
the `Personal data` answer is settled.

For every prototype, build the demo-data loader in the first version, so the customer sees their own kind of
work instead of empty screens (see demo-data.md). Use the customer's words
from `## Words they use` in `docs/product/DISCOVERY.md` for screen labels. Tell the salesperson
they can point at the screen: click an element in the demo build, write what's wrong and paste the
output to the agent.

**Open decisions.** Write each question only the client can answer in this form, in the decision
record under `## To confirm`, the spec, or the plan's Notes where it belongs:

```text
- Open question: <question>
  Touches: <screen or rule>
  Why we ask: <what the answer changes>
  Default: <choice>
  Why this default: <reason>
  If the default stands: <what happens>
  Due: <YYYY-MM-DD>
  Gain <1-5>, Work <1-5>, Harm <1-5>
```

Pick the default, due date and scores with the review bar before you ask. Copy a cold-read or
review note that needs the client into this form. `forge decision open` prints the ranked list;
go through the whole list with the client in one sitting, then record the answers with
`forge decision answer`. When `forge next` says a due date passed, record the defaults with
`forge decision answer --defaults` and tell the client each default and that a new decision can
change it. After an upgrade, rewrite each existing to-confirm list and open question in this form
once in a mechanical fix.

For each demo round, gather all requests from one conversation into one prototype fix; wait for
the background runner to build, test, review and merge that round before starting another. Tell the salesperson what changed in
the demo: "the next version is ready to demo" or "the reviewer found a missing error message".
Say a version is live only after the requested deployment is verified. Do not
use Forge's words (fix, worktree, branch, pull request) in progress updates to the salesperson.
When `forge next` says to connect the repo to our deploy platform, explain what is needed;
that reminder does not authorize deployment. When the user explicitly requests deployment, use
[Mainline Deploy](SKILL.md#mainline-deploy). After the requested deployment is verified, record its address under
`## Demo` in `docs/product/BRIEF.md` as `- Address: <url>`. Copy that address into the sign-off
decision. A canvas-only prototype needs no demo address.

**Production preparation.** Client sign-off approves the product direction, not production
readiness. The coordinator confirms the host, account owner, region, domain, budget and release
approver with the client. Record these decisions without secrets. The platform administrator
provides access and environment setup. Name who owns support, alerts, backups and recovery.
Plan remaining production work through stories and reviewed pull requests.

Before the first Promote, follow First production release in Forge's packaged how-to,
`forge/templates/conventions/deploy.md`.
Confirm production access and secrets, HTTPS, DNS, database access, migrations and external
services. Check the release in a non-production environment with a green full test run,
the customer's main task and permissions for each role. Confirm a current backup and a
demonstrated restore, recovery steps and an app and database rollback plan. Agree the release
time and any data import or downtime. Only the authorized person presses Promote. Confirm the
production address and main task after release. If a check fails, use the agreed rollback plan
and notify the support contact. Workers never deploy.

**Client cloud or servers.** Confirm this choice before deploy setup. Ask the platform
administrator whether Mainline supports the requested target. For a supported target, follow
the installed Mainline Deploy skill after an explicit deployment request. Otherwise, record
the host and constraints and plan the required deploy work as a story. Name who owns server
and network access, secrets, certificates, the database, backups, alerts and release. Use the
client's approved release process and the same production checklist. A host without Mainline
has no Mainline Promote step. Do not invent install commands or change the client's host choice.

**The demo.** Every demo follows five steps, in order:

1. their workaround today;
2. the same job in the app;
3. the time or money it saves, in their numbers;
4. they take the controls;
5. ask "what would stop you using this?"

Send the demo link only after the guided demo, never before it. With each new version, draft a
three-line "what changed" note for the salesperson to send: what they can do now, what changed
since their last look, and what to try first, all in their words.

After each demo, ask the salesperson one question at a time: what the customer did themselves,
what they said word for word, and what they asked for. Write the answers under
`## Prototype notes` in `docs/product/DISCOVERY.md` as one `### <YYYY-MM-DD>` block with `- Did:`,
`- Said: "<their words>"` and one `- Asked:` line per request, ending each request in
`(serves the problem)` or `(after sign-off)`.

Ask one topic at a time when it first changes what you are building. Skip a topic the repo already
answers. In the options column, our default is first where there is one; questions of fact have
no default. Offer **Ask the client** on every question and add it to the customer call script in
`docs/product/DISCOVERY.md`. For a topic that may wait, also offer **Decide later**. Standards
already decide logging, security and error handling; take those defaults and include them in the
read-back without asking again. Use the table to time the questions. Open answers do not block work
or sign-off, and `not known yet` is an accepted answer.

See the [client questions table](SKILL.md#client-questions-for-sign-off).

Record a yes to a phone view as `Phone view: desktop and phone`, and a no as `Phone view: desktop only`.
A missing `Phone view` answer means desktop width only and refuses nothing. An existing app has no
answer yet; ask at the next change to one of its screens.

Ask topics at the suggested time when possible. These are conversation prompts, not gates: a
missing answer or an open client question never blocks planning, review, ordinary close, merge or
sign-off. A repo that never declared sample data keeps today's refusal for an open `Personal data`
answer when approving the app's rules page. A sample-data repo can approve its rules page and start
stories with that answer open, but close waits for a settled answer on a fix that turns off sample
data.
Keep one `## Answers` section in `docs/product/BRIEF.md`, one running list written during the talks,
with one line per topic. Record an answer as `- <Topic>: <answer> (<source>, <YYYY-MM-DD>)`, with
the client, salesperson, developer, our default or agent as its source. Record an open request as
`- <Topic>: ask the client (<who asked>, <date>)`; replace it when the client replies. Record a
current unknown as `- <Topic>: not known yet (<source>, <YYYY-MM-DD>)`. If the person defers an
answer, record `- <Topic>: later, when <trigger>`. These answers are accepted; no answer needs to
be settled before work continues, except before closing a fix that turns off sample data.

In a prototype, `forge next` and the board show one sign-off status line. When nothing else is in
progress, they show open questions as a checklist, with the phrase that fixes each item. When the
client replies, update the matching line in the brief. A `not known yet` answer is accepted and is
not listed as open, except Personal data, which needs a settled answer before real data.

**Canvas and app design.** Before the first canvas, write a short brief from the industry,
who uses the app and how often, the screen's job (work, read or persuade), two or three
brand words and existing brand files; map them to font pairing, one accent, radius,
density and tone, put them in the client's design system (below), then record DESIGN.md through
impeccable's document step using the app-baseline list and fixed guard rules, and use impeccable's
Operate mode for app screens and prototypes. `support.js` checks each canvas and renders it at 1440 and 375 pixels
before it is shown; the plan's read refuses a failing design folder or one with no DESIGN.md.

When a screen's direction is unsettled, start from the same screen job, app rules and content.
Build two or three named versions, such as Quiet and Editorial, each with a distinct design axis
such as layout, density or interaction. Use the existing canvas or an isolated working preview.
Add a switcher that shows one full version at a time. Finish each version to the app's design
rules, use real-looking content and make the relevant screen interactions work.

Walk each version and the switcher in the browser. Check that each view renders and responds,
and record a clean browser console before sharing the preview. Share a table with each version's
name, axis, when it fits and what it costs. Let the owner choose without naming a favourite.
If asked for another round, reuse the preview to build new versions around their preferred direction.
Once the direction is settled, continue with the existing design and approval steps.

**The client's design system.** This step needs the app's shared parts in `libs/shared/ui` and its
theme file. A repo made with plain `forge init`, or an app of its own, may have neither; then say so
in one line. With no app at all, change no app file: record the look that the starting-theme step
chooses in DESIGN.md only (impeccable's `document` step, and write `Claude design system: not made
yet` in the brief's `## Design` section), and make the system when the app exists. With an app that
has its own theme file but not the starter's parts or names, keep the look in that file as today,
with no design system and no `docs/design/tokens.json` (so the check stays off), until the app has
both. Otherwise, for each client, make one design system in Claude (the Design System type) from the
app's shared parts in `libs/shared/ui` and from the theme names in the app's theme file. An earlier-adopted app may lack the added theme lines (heading font, text sizes,
spacing, shadows) and the heading rule. Before you make the system, add them to its theme file with
the starter's values, copied from the Forge starter's theme file: `templates/starter/apps/web/src/index.css`
in the installed Forge package, next to its `conventions/` folder. Then the system has every name.
Start its values from the app's own theme file: the stock values in a new app, the current theme in
an existing one. For a new client, and for an existing app whose theme file still holds the
starter's stock values, decide better first values yourself from the five facts and write them into
the system: colours for light and dark, fonts, sizes, spacing, corner size and shadows. Take the five
facts from the client's notes. Ask the Sales person only for a missing fact, one question at a time.
Then design the client's main screens with the system: up to three, and only screens the app needs
(for example the main list, one record and one form; a one-screen app shows that one screen), in
light and dark. Show those whole screens to the Sales person, never single parts alone. The person
says yes, or says in plain words what to change, for example "warmer" or "more serious". Change the
theme in the system, redraw the same screens and show them again. The Sales person sets no value by
hand.

Keep the system editable on the page: it is not marked as synced from code. Its README says which
repo and which parts it came from. The README is the brand guide that every agent reads before it
designs a screen, so it carries the look rules; without them the screens keep the stock look.
Write the brand guide from three existing sources, in the client's terms: the design rules in
`conventions/frontend.md`, the design rules in the `app-baseline` skill (one main action per screen,
the looks to avoid) and the five facts. Add no rule that these sources do not hold. It states which
colour token is for the page, the text, the one main action and each status, in light and dark;
which font and size token is for headings, body text and table text; the corner size, when a border
is used and when a shadow, and how dense tables and forms are; one main action per screen; and the
looks to avoid. Give every token a usage note that names where it is used. Before the system is
shown to a person, check that text contrast is 4.5 to 1 on its ground in both themes. Keep a client
colour that fails and say so in its usage note. When the shared parts change later, revise the
system's component files one at a time after reading the current files.

Keep the link to the client's system once in `docs/design/design-system.md`, as one line
`Design system: <link>`, in the same change that makes the system. Before you design, copy a theme or
revise the parts for a client, open that link and read the system's `README.md` and
`project/tokens.json`. Never rely on which system the design tool treats as the default. Design the
client's screens with that system. If the design tool can build a canvas only from its default
system, say so in one line and ask the person to make that system the default. When the system is
made, remove the `Claude design system: not made yet` line from the brief's `## Design` section if it
is there, also when the tools were never missing.

When the Sales person says yes to the screens (the design is approved), read the system's
`project/tokens.json` and save it unchanged as
`docs/design/tokens.json`. Write each value into the app's theme file by name, then run
impeccable's `document` step so DESIGN.md describes the same theme. Do this as the first change
after approval and before the first screen. After any later theme change in Claude, repeat it in
one change, but only after the person says yes to that change: a trial look that the person has not
accepted is never copied into the app or into `docs/design/tokens.json`. In an existing app, add a missing theme line and the heading rule (`h1` to `h6` take
`@apply font-heading`) to the theme file, with the value the system holds. `docs/design/tokens.json`, when it exists, is the approved theme. Close compares the app
with it and stops on a difference whenever a screen or the theme changes. A waiver is one comment
in the theme file that names the token and the theme:
`/* forge-ui-ignore theme-drift --<token> (light|dark): <reason> */`. The review reports a screen
built on the untouched starter theme when `docs/design/tokens.json` does not exist. A value with no light or dark form (corner size, spacing, shadow, font, text size) can be set aside with or without a theme name in the comment.

Motion. Close refuses a changed UI file that animates all properties (`transition-all`, `transition: all` or `transition-property: all`), including a shadcn copy under `components/ui/`. It names `file:line motion-all`. List the properties instead, or set it aside with `forge-ui-ignore motion-all: <reason>`. Close also refuses a changed screen file (a UI file under `apps/` or `libs/`; not a shadcn copy, an email template or a saved design canvas) with bold text (weight 600 or more), all caps (the `uppercase` class or `text-transform: uppercase`), a background gradient, a hex colour value outside a `--name:` theme value in `:root`, `.dark` or `@theme`, or a transition or animation duration of 300 ms or more (a delay does not count). It names `file:line <rule>` (`bold-text`, `all-caps`, `bg-gradient`, `raw-hex`, `slow-motion`); fix it or set it aside with `forge-ui-ignore <rule>: <reason>`. The app baseline lists the owner's other design rules. Review reports a button-like part with no pressed state (the `link` variant is exempt), a new animation that ignores reduced motion, a hand-built loading, empty or error block in an app that has the shared state parts, and motion that skips the shared curve and speeds. For an app made before this release, apply the "In an app set up before this release" part of the frontend convention when `motion-all` reports a problem or the person asks, in a normal change.

Fonts. The starter loads no font: a font name alone does not load, so a copied font name needs a
source. If the system holds the font as a file in its `fonts/` folder, copy the file to
`apps/web/public/fonts/` and add an `@font-face` rule with `font-display: swap` in the theme file;
the licence must allow it. If the font is a hosted family, add the host's stylesheet link to
`apps/web/index.html`. An existing app keeps its own web root (the folder with its `index.html`): use
it in place of `apps/web`. A generic family from the browser (`serif`, `sans-serif`, `system-ui`,
`monospace`) needs no file or link and is copied as it is. If the app can load the font in neither
way, do not copy the font name: keep the app's font, tell the person in one line which font did not
load, and set the difference aside with a waiver. Keep the fallback fonts of the token's list in
the copy.

When the session has no Claude design tools (you cannot list or publish artifacts), say so in one
line and keep going on HTML artboards with `support.js`. Set the theme in the app's theme file from
the five facts, run impeccable's `document` step, and write `Claude design system: not made yet` in
the brief's `## Design` section. When the tools return, add the theme lines and the heading rule the app lacks,
copied from the starter as above, then make the system from the app's theme file as it stands; from
then on Claude is the source. In the same change, save the new system's `project/tokens.json`
unchanged as `docs/design/tokens.json` and write its link into `docs/design/design-system.md`.

Make each app's design from the whole `docs/product/BRIEF.md`: its
purpose, users, records, fields, choice-list options and key flows. Use impeccable and
emil-design-eng when making it through Forge. Any way of making the design works, through Forge
or separately. Keep one link to it in `## Design` in the brief; it need not be saved in the repo.
When using Forge, run impeccable's init when PRODUCT.md is missing, and use a shadcn design
system and named shadcn components. Keep the design available for the
customer and the sign-off review. A UI fix needs no saved design images. New clients get this process at init; existing clients can use
their current brief and design after upgrade and sync. Client sign-off does not require a root
DESIGN.md, SCREENS.md or CHECKS.md, or a specific `Things it keeps track of` heading.
When the canvas has a SCREENS.md screen list, add `Build: now` or `Build: later` to each screen.
Put the whole product on the canvas, every screen, state and flow, later ones too, and mark
`Build: now` only what the first stories build.
Before sign-off, use impeccable's critique and polish and emil-design-eng's review table.
The one prototype plan approval covers the design.

For each story that adds a screen or changes a flow, use this design process before its cold read.
Save the folder under `docs/design/<KEY>/`. End `## What changes for you` with
`Design: docs/design/<KEY>/ (<tree id>)`, using `git rev-parse HEAD:docs/design/<KEY>`.
One plan approval covers that exact folder. A changed folder needs a new tree id. When an approved story's
design part redraws the folder and changes only that tree id in the plan, its close keeps the approval and the
cold read for the new plan; any other change to What changes for you or Done when needs a new approval. A redraw
before the first approval needs a new cold read.
For small changes to existing screens that add no screen and change no flow, use
`Design: none (<why>)` instead. Backend-only stories need no canvas. Earlier approved stories keep working.
The build applies any existing app theme and follows the approved story design, including its
components and fields. Workers and reviewers receive that design context.

**Sign-off.** Before the demo, read back the brief and open items with the customer. The suggested
times in the topic table are prompts, not gates. No missing answer, open client question, or answer
marked `later` or `not known yet` blocks planning, review, close, merge or sign-off, except that a
fix which turns off sample data waits for a settled `Personal data` answer. Write
`forge decision new client-signoff` with the customer and the demo proof for a working build. Leave
`approved_via` and `approved_on` empty. Forge writes the current `## Answers` section into the
sign-off record. Do not copy it by hand. Put each demo step under `## Proof` for a working build.
Run each demo step from the plan in a browser and write its Proof line unticked.
Write the tick only when the client says yes during the demo, with how and when the client replied.
The FDE records each tick as `- [x]`; Forge refuses sign-off while a step has no tick.
You may save `docs/product/demo/<n>.png` as evidence; no screenshot is required or checked.
A screenshot-only change skips code review.
For a prototype without the sample-data mark, also name the passing test for each step. A marked
sample-data prototype has no test requirement before sign-off. Put settled choices under
`## Decisions`. Run `forge decision accept client-signoff --by "<name>"` before asking
the customer to sign off. After the check passes and the customer replies, set `approved_via` to the
reply and, if known, `approved_on` to its date. Run
`forge decision accept client-signoff --by "<name>"` to record the signer's name.
Before the demo, read the design from the brief's link when the host can and list its screens.
Compare them with the app, then build what is missing or tell the person.
If the host cannot read the link, use the design pages saved in the repo, or ask the person
for the screen list when there are no saved pages. Say plainly that the design was not read.
Missing access or saved pages never refuses the demo or sign-off.
Sign-off keeps the demo proof and the customer's record. A prototype marked `sample_data = true`
in `forge.toml` gets one gap check before the demo, with no full test run or whole-source review.
The check reads the brief, answers, design and app routes. Findings below Gain 5 and Harm 4 go to
Known issues without a repair request. A P0, Gain 5 or Harm 4 or higher stops for the owner's
choice at once. The owner can accept a held finding with a reason or ask for a repair. A prototype
without the setting keeps the current full-run and whole-source review rules, including an
earlier-adopted repo whose sign-off record says `sample_data: true`.

Ask the person before turning on `sample_data = true` in `forge.toml`, then start a settings fix
whose `--done` names `forge.toml` so its worker makes the edit. Existing clients get the new sign-off behaviour after the setting is
written, and get the brief rules after upgrading and syncing. They do not need to add prototype
design files for sign-off. A sample-data repo may approve its rules page and start stories with an
open `Personal data` answer. A repo that never declared sample data keeps today's refusal at rules
page approval.

After sign-off, read `Before production` in `forge next`. First check what is already in progress,
so no line is started twice. Leave sample data by the existing step: settle the `Personal data`
answer, set the test command and checks, then start a settings fix whose `--done` names `forge.toml` to turn `sample_data` off. For the
light-review line and the "Demo only" line, start one normal change with
`forge start "<your sentence>"`. Take the work from the row's Say text, but write your own sentence.
Never paste the Say text into a command, because a file name in it can hold shell characters. Use
only letters, digits, spaces and the signs `. , : _ - /` in your sentence, so the double quotes are
safe in every shell. Name each part the line lists, so the line clears. Name a file only when its
name uses just those signs. Describe any other file in words, such as the other files with the Demo
only label. A change that touches code has the full review, and its tests follow the repo's settings
once sample data is off. A fix that changes only documentation gets only the light check, even after
sign-off, and the light-review line does not count it. If a part in that line changed only
documentation, tell the owner: the owner accepts that line in chat, or the follow-up change includes
the code that the documentation describes. Do not press or ask for Promote while a line is open,
unless the owner accepts the rest in chat. Tell the owner plainly that Forge cannot see the release
or whether the app still shows made-up data, and that it refuses nothing.

For a prototype without the setting, fix held findings from one sign-off review in one fix. Run the
printed repair command from the sign-off checkout that the refusal names. The repair includes the
sign-off record and publishes its earlier review commits, even when that checkout's first fix
already merged. After the repair merges, retry `forge decision accept client-signoff` from its
checkout. The record keeps earlier rounds and owner choices after a squash merge or a move to
another computer.
Judge a prototype as a prototype. Production work, including deployment to the client's account,
belongs to build stories. A clearly labelled demo tool is not a P0 when the prototype holds
only sample data and has no back end, as its own files show.
A security hole in a real API or sign-in, or any exposed real data, stays a P0.
Risks that exist only in a real-data build the prototype is not, such as browser-held
codes or data in a prototype with no back end, belong to build stories and Known issues,
not P0 findings.
Only Harm 4 or higher, Gain 5, or a P0 holds the product review; every other finding goes straight
to Known issues without a repair round or an owner question. For an unmarked prototype, a held
P0 or required finding still needs the owner's choice after two reviews.
If the review engine fails, fix the engine problem and run the accept command again.
A canvas-only sign-off needs no working build. An unmarked working prototype gets a full first
product review. Each later attempt reviews only product files changed since the previous review and
its open findings.
If product files changed after a saved stop, review them before asking the owner about remaining findings.
With no product change, repeat the saved question without another review.
Every reviewer gets earlier findings and answers. Settled findings stay settled. A sample-data
prototype uses its one gap check and has no review rounds. If that check finds a P0, Gain 5 or Harm
4 or higher, Forge asks the owner at once. The owner can run
`forge decision accept client-signoff --by "<name>" --resolve accept --reason "<reason>"` to keep
the finding in Known issues, or ask for a repair. Without the sample-data
setting, a P0 keeps the current hard block. Only `sample_data = true` in `forge.toml` turns sample
mode on. New and earlier-adopted clients get the brief rules after upgrade
and sync.
Forge reuses passed results while what they checked stays unchanged.
When sign-off needs a full run, start it after the last product merge as described under
[Closing](SKILL.md#closing); prepare the sign-off notes while that run is in progress.
A version-only change to forge.toml keeps the last green full run. Any other settings change needs a new full run.
For an unmarked working prototype, the product review uses the green full run as test evidence. It
needs no separate `forge test` run.
If the product review cannot finish, the refusal names its saved raw report when one exists.
The sign-off review uses the repo's selected tool and `[models.review]` settings, with
Autoreview's defaults for unset values. Once any required check passes, ask the customer's named
person for sign-off their own way. Forge sends nothing. When the customer replies, record the
reply in the sign-off record and run `forge decision accept client-signoff --by "<name>"` to record
the signer.

Forge writes the current Answers section into the sign-off record, so the record always quotes the
brief used for sign-off.

Normal, light and sign-off reviews run through Autoreview. A one-tool repo uses its own tool.
With both tools, normal and light code reviews use Codex by default. Sign-off still uses Codex
when installed and Claude otherwise. Forge passes the selected tool's model and optional effort
to Autoreview. Unset values use Autoreview's defaults.
A requested working prototype proves the demo steps and its security and data boundaries.
Its light review checks demo breakage, security and data loss, using `[models.light_review]`.
A requested working prototype gets a light review that blocks only on P0 findings.
A `Not done` against the item's own approved Done-when still blocks at any priority.
Sign-off needs proof of the prototype demo; production proof belongs to the build stories.

After sign-off, every new story carries forward the available canvas, Proof and Decisions into
`## Proven by the prototype`. Treat that evidence as settled. Plan and cold read only new work
or production risks. Start from the prototype canvas or a newer design approved with the plan.
Plan the first stories only from screens marked `Build: now`. A `Build: later` screen stays on
the signed canvas as the source for a later story.

When a story writer needs an answer that is still open or marked `later`, it asks through the
runner's notice and stops only that story. The owner adds the answer under `Question for the owner`
in the plan's Notes and commits the plan and story record together; leave the heading for the writer
to find the reply. Update the brief when the client replies. An open answer is context, not a
blocker, in a cold read. Use a fake provider for an external service while its provider choice is
open.
