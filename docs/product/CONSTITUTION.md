# Gantry constitution

The product facts are in docs/product/BRIEF.md.

## Principles
- Is it needed at all? Deleting beats fixing.
- Add work only when F x H >= 2 x C. F, for the first 1,000 users: 1 rare, 2 weekly, 3 daily. H: 1 cosmetic or the person's own data, 2 wrong information or a broken step, 3 a P0. C: 1 for 20 lines or fewer with no model call or user step, 2 for up to about 150 lines or one model call or user step, 3 for more, or a new table, job, workflow or flag.
- Choose the simplest option.
- Rules are stated, not policed.

## Defaults
- How do people sign in?: Console sign-in through Authentication & Access (local authorization link for the operator, then administrator-managed access). Chat users are identified by their channel account (Slack, Teams, Telegram, Discord), never by a Gantry password.
- Can people see each other's information, or only their own?: One self-hosted install per organisation. Console users see the whole install, by Console role. Chat users reach only the conversations and AI employees they are installed into.
- Who can add people and change what they can do?: Console administrators. AI employees never change their own access.
- How many people will use it, and how many at the same time?: One organisation per install. Plan for up to a few thousand chat users and a few dozen AI employees; several hosts can run against one Postgres.
- How much information will it hold in a year (rows, files)?: Postgres for settings, conversations, memory, jobs, events and audit. Skill and toolchain files can live in S3-compatible storage; conversation file bytes on S3 come with the story on the roadmap.
- Does anything you enter today live in a spreadsheet or old system? Should we bring it in?: No import. `settings.yaml` is reconciled into Postgres at start.
- Should it work with no internet (for example in the field)?: Online only. A local or private model endpoint is allowed; the install needs reach to its chat providers.
- What devices: phones, tablets, desktop? Which matters most?: Desktop first. The Console keeps a working phone layout with its menu.
- Do people need to pay in the app (one time, subscription, invoices)?: No payments.
- Should the app send messages (email, text, push, in-app)? About what?: AI employees reply in the chat channels they are installed in. One named admin channel for admin notices is on the roadmap. No email, text or push messages from Gantry itself.
- Which languages and currencies, date formats, time zones?: English. Times stored in UTC and shown in the viewer's time zone. No currency.
- Does it need to connect to other tools (calendar, accounting, CRM, maps, email)?: Through MCP servers, skills and reviewed capabilities that an administrator attaches; no built-in integrations beyond the chat channels and model providers.
- What happens if someone deletes something by mistake? Do you need history of who changed what?: Every change to an AI employee's access, persona and settings is versioned and written to the audit trail. Offboarding keeps history.
- Do you need reports, charts or exports (PDF, Excel)?: Per-employee usage and audit views in the Console. Exports come with the story that needs them.
- Should the public see any part of it (a landing page, a public form)?: No. Everything is behind sign-in or channel identity.
- Do you have a logo, colours or a style you must match?: The Gantry V2 look in DESIGN.md, light and dark.
- Do you need to upload files or images? How large?: Chat attachments only, within each provider's limits.
- Who fixes problems, and how fast must it be back up if it breaks?: The customer's IT team runs the install; `gantry doctor` and Diagnostics name the blocker. No uptime promise from Gantry.
- Is there a date you must launch by, and a budget for running costs per month?: Self-hosted on the customer's machines; model costs are the customer's own.
- Does anyone need to use it with a screen reader or have other access needs?: WCAG 2.2 AA for the Console and onboarding.

## Roles
| Record type | Role | Actions |
| --- | --- | --- |
| AI employees, their access, persona and settings | administrator | view, create, edit, disable, offboard |
| AI employees, their access, persona and settings | viewer | view |
| Skills, MCP servers, model providers, channel accounts | administrator | view, create, edit, attach, detach, remove |
| Skills, MCP servers, model providers, channel accounts | viewer | view |
| People and their provider identities | administrator | view, edit |
| People and their provider identities | viewer | view |
| Jobs and approvals | administrator | view, create, edit, approve, cancel |
| Jobs and approvals | viewer | view |
| Audit trail | administrator | view |
| Audit trail | viewer | view |
| Console access | administrator | view, invite, change role, remove |

## Growth notes
- Users and records: one install per organisation; first deployments are KnackLabs engagements (next a Teams-first BFSI client), then self-serve installs.
- Heavy background work: model turns, scheduled jobs and delegation run through the run admission queue; pg-boss only triggers schedules.
- Other systems: chat providers call in (Slack, Teams, Telegram, Discord, web SDK); Gantry calls model providers and attached MCP servers.
- Where the data stays: self-hosted, so the customer decides. Regulated clients need a no-egress mode (on the roadmap).
- Parts that can become their own product: the SDK (`packages/sdk`) and the shared contracts (`packages/contracts`).

## Architecture choices
- Stack: Node 24 and TypeScript; the runtime (`apps/core`) serves HTTP with Node's built-in `node:http` and uses Drizzle on Postgres, with `pgvector` and `pg_trgm`. This is what the code already uses.
- Package manager: npm workspaces (`apps/web`, `packages/contracts`, `packages/sdk`, `examples/*`); the runtime is the root package.
- Folder layout: `apps/core/src` split into `domain`, `application`, `adapters`, `channels`, `runtime`, `control` and the other existing areas; `apps/web` is the React 19 and Vite Console; `packages/contracts` holds the shared API types; `ops/` holds Docker and service files. Keep new code in the existing area that owns it.
- Provider and channel neutrality: provider and channel specifics stay in their adapters, registered at bootstrap; core runtime code never names a provider.
- One API, three clients: the Console, the CLI and the AI employee itself use the same control API.
- Authority: an AI employee acts only through reviewed semantic capabilities a person approved (decision 0020, with the Console attach exception in decision 2029).
- Migrations: Drizzle migrations under `apps/core/src/adapters/storage/postgres/schema/migrations/`; no back-compat dual reads, because the product is early stage.
- Tests: unit tests for pure rules, Postgres integration tests for storage and recovery contracts, one end-to-end test per user-visible Done-when item, run nightly. The web app keeps only its three onboarding unit tests.
