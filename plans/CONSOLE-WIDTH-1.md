# Make console page widths consistent

2 parts · Risks: none · New moving parts: none

## What changes for you

- Every console page has the same content width (at most 1240px, like Roster and Tools) and the same left edge, so content no longer jumps when you move between pages.
- On narrow windows and phones, every page shrinks the same way and keeps the same side spacing.
- Forms on Profile and Authentication & Access keep a readable form width inside the shared page width; the page edge still lines up with other pages.

Design: none (no new design; reuses the Roster, Tools and Onboarding page layout: same width, gap and header position)

## Why

Different page widths make content jump when people move between console screens.

## Done when

1. **Every console page, including detail pages, uses one shared page container: the same left edge, the same 1240px maximum width and the same gap at desktop width, and it shrinks without sideways scrolling on a phone.**

## Risks

Risks: none

## For the builders

### Done-when details

1. Evidence: a new end-to-end test `apps/core/test/e2e/console-page-width.postgres.e2e.test.ts` opens, against a real database, Overview, Waiting on you, Conversations, one conversation, Roster, one employee, Skills, People, one person, Model providers, Tools, Jobs, one job, Diagnostics, Models, Guardrails, Activity, Capacity, Memory engine, What I remember, Channel accounts, Roles, Profile and Authentication & Access. At 1920x1000 (wide enough for the 1240px maximum beside the sidebar) it reads the bounding box of the element marked `data-slot="page-container"` and asserts every page has the same left and width (1240). At 390x844 it asserts the container is no wider than the viewport and `document.documentElement.scrollWidth <= 390` on each page. Reuse sign-in and seeding helpers from `console-shell.postgres.e2e.test.ts` and `phone-console-navigation.postgres.e2e.test.ts`.
   Edge cases: a page still loading or empty still renders the container (put it outside loading and empty states). Inner content may set its own narrower width (the Skills empty note `max-w-[420px]`, the Profile and Authentication forms) but never the page wrapper.
   Out of scope: the New employee screen is a dialog over the Roster, not a page, so it gets no page container. The chat pages are on sample data and get the container only (no other change). `apps/web/src/ui/lab/*` is a design lab, not a console page.

### Shared component

`PageContainer` in `apps/web/src/ui/compositions/page-container.tsx`: renders `<div data-slot="page-container" className="mx-auto grid w-full min-w-0 max-w-[1240px] gap-6">` and accepts `className` for page-specific extra classes (for example `tabular-nums`, `wrap-anywhere`, badge colour selectors) merged with `cn`. No width variants. Every route replaces its own `mx-auto ... max-w-[Npx] ...` wrapper with it, keeping its extra non-width classes. Gap is always 6 (Channel accounts 5, job detail 4 and chat detail 5 move to 6).

Follow the Roster (`apps/web/src/features/agents/routes/`), Tools (`mcp-servers-route.tsx`) and Onboarding design language. Run unslop and simplify on the changed routes; change nothing beyond the wrapper.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Shared page container | Adds `PageContainer` and uses it on the operations, agents, people, channel accounts, chat, auth and preferences routes; adds the width e2e test | 1 | apps/web/src/ui/compositions/page-container.tsx, apps/web/src/features/operations/routes/*, apps/web/src/features/agents/routes/*, apps/web/src/features/people/routes/*, apps/web/src/features/channel-accounts/routes/*, apps/web/src/features/chat/routes/*, apps/web/src/features/auth/authentication-access-route.tsx, apps/web/src/features/preferences/preferences-route.tsx | apps/core/test/e2e/console-page-width.postgres.e2e.test.ts | | yes | |
| T2 | Runtime pages use it | Uses `PageContainer` on Jobs, job detail, Models, Guardrails, Activity, Capacity and Memory engine | 1 | apps/web/src/features/runtime/routes/* | apps/core/test/e2e/console-page-width.postgres.e2e.test.ts | T1 | yes | |

New moving parts: none

## Notes

Ruling: one width for every page, 1240px - owner asked that widths be "same and stable"; Roster and Tools already use 1240.
Ruling: New employee stays a dialog with no page container - it renders only a dialog over Roster, so a container would show nothing (cold read round 1, finding 3).
Ruling: Profile and Authentication forms keep their own inner width inside the shared container - the page edge lines up, long form lines stay readable.
