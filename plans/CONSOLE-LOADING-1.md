# Keep console navigation steady while pages load

2 parts · Risks: none · New moving parts: none

## What changes for you

- Navigate between console pages without a full page reload. (Source: owner request, 15 December 2026)
- Show a reusable, visibly labeled loading skeleton while page data loads. (Source: owner request, 15 December 2026)
- Keep session checks and expired-session handling consistent with background sign-in refresh. (Source: owner request, 15 December 2026)

Design: none (uses the existing console loading pattern, page links and sign-in screens without adding a screen or changing the steps)

## Why

Navigation can flash the sign-in loading screen, and some pages appear empty while their data loads.

## Done when

1. **Opening a person from the People page and moving between console pages does not reload the browser.**
2. **After the first load, normal navigation does not show the sign-in loading screen.**
3. **Pages show a visible loading skeleton while delayed data loads, including providers and custom roles.**
4. **An expired session leads to the appropriate sign-in flow.**
5. **An end-to-end browser test covers navigation, including a person row, with delayed APIs.**

## Risks

Risks: none

## For the builders

### Done-when details

1. **People and console links keep the same document.** The person name is a plain anchor. Use the existing TanStack Router Link to `/people/$personId` with the raw ID as a parameter. The router owns the `/ui` prefix and encoding. Keep the link keyboard accessible. In “Delayed navigation keeps the same document”, mark the window after sign-in, click People, open a seeded person by name, then click Model providers. Check the correct detail URL and identity, the destination heading and the unchanged marker at each stop. Fail on any new main-frame document request.

2. **Only initial sign-in can show “Preparing your console”.** The root checks the session in beforeLoad and sets pendingMs to zero. Keep first entry gated and public auth routes accessible. Limit AuthLoadingPage to initial verification. Keep the signed-in shell mounted while subsequent checks run, and use the returned role, mode and expiry. Preserve the existing local renewal hook and its activity and visibility handling. In “Session checks keep the console visible”, hold the initial session GET on a protected entry, then release it. After the shell appears, observe the page through a sidebar click with the next session GET held and released. Assert the shell stays visible and record even brief appearances of the auth heading with a DOM observer. Allow intent preloading. Check that local background renewal still runs without bringing back that heading.

3. **Delayed data has a visible label and skeleton.** PageState currently exposes its loading title only through aria-label. Render the title visibly with its existing busy state and Skeleton primitives. Reuse that loading branch for providers (currently text only) and custom roles (currently an empty table body). Use each role query’s own loading state so one completed list stays usable while the other waits. Keep loading markup valid inside or in place of the table. Suppress premature empty counts and messages. Preserve loaded content on background refresh and existing error, retry and settled empty states.

   In “Delayed navigation keeps the same document”, hold the first uncached `/ui/api/people` and `/ui/api/model-providers` reads in turn. For each, assert visible loading text and a visible `[data-slot="skeleton"]` in the same busy region, then release and verify replacement by results. People and person detail share a query, so a cached detail need not show a skeleton. In “Custom roles show loading until results arrive”, open `/ui/roles` directly with `/ui/api/roles?…&kind=custom` held by parsed query parameter. Verify built-ins render, the custom section shows both label and skeleton, then the real rows or settled empty state replace them.

4. **Expired sessions return to the right sign-in screen.** In “Expired sessions return to sign-in”, invalidate the signed-in browser session before protected navigation and verify the session GET returns 401. Local mode goes to `/ui/auth/local?reason=session-expired`, hosted mode to `/ui/auth/sign-in`. Assert the public screen settles without a redirect loop or protected content. Exercise both modes with shared setup, adapting the response mode at the browser boundary as in console-mcp-attachments for hosted coverage. Check expiry during a protected data read too. Use the same mode-based destinations for confirmed expiry in browserFetch. Keep action-specific requests for fresh authorization distinct from session expiry. A background renewal failure alone must not force sign-in.

5. **The browser test follows real links under delay.** The case in item 1 also proves this item. Use Playwright and `withSignedInConsole` from the signed-in-console harness with real Postgres. Seed one person as in console-page-width. Install request gates before clicks, wait for observable states and release real responses without fixed sleeps. Direct page loads are for setup and the separate roles case only. Keep both named test files in the nightly Postgres suite.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Follow a person through a loading console | People opens the right person in place. Delayed pages show labeled skeletons. A browser test follows the links under delay. | 1, 3, 5 | apps/web/src/features/people/routes/people-route.tsx, apps/web/src/ui/compositions/page-state.tsx, apps/web/src/features/operations/routes/providers-route.tsx, apps/web/src/features/agents/routes/role-library-route.tsx, apps/web/src/features/agents/components/roles-library.tsx, apps/web/src/features/agents/components/custom-roles-table.tsx, apps/core/test/e2e/console-loading.postgres.e2e.test.ts | apps/core/test/e2e/console-loading.postgres.e2e.test.ts — Delayed navigation keeps the same document (1, 3, 5), Custom roles show loading until results arrive (3) | | yes | |
| T2 | Keep the console visible during session checks | Signed-in navigation keeps the shell visible. Expiry opens the correct sign-in screen. | 2, 4 | apps/web/src/app/root-route.tsx, apps/web/src/lib/auth/browser-auth.ts, apps/core/test/e2e/console-session-navigation.postgres.e2e.test.ts | apps/core/test/e2e/console-session-navigation.postgres.e2e.test.ts — Session checks keep the console visible (2), Expired sessions return to sign-in (4) | ONBOARD-CONNECT-1/T1 | yes | |

New moving parts: none

## Notes

Ruling: extend PageState and retain the router’s session checks - the existing skeleton, router and renewal hook cover the work without a second session cache, timer or loading system.

Ruling: start T1 independently - neither part touches EMPLOYEE-DELETE/B. Only T2 shares root-route.tsx with ONBOARD-CONNECT-1/T1, so it waits for that merge. The other story owns local-session-renewal.ts and the server changes. Its branch already calls useLocalSessionRenewal from RootLayout.

Ruling: keep two parts - T1 estimates six hand-edited production files and about 140 new test lines. T2 estimates two production files and about 160 new test lines. Both reuse signed-in browser setup and should stay below 400 changed lines each.
