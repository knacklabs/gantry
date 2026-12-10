# Recover Slack messages after reconnecting

2 parts · Risks: Slack history access, rate limits, and longer retention of compact receipts · New moving parts: Postgres replay cursors and a Socket Mode recovery loop

## What changes for you

- Messages sent while the Slack connection is down can reach the agent after it reconnects.

Design: none (recovered messages follow the existing Slack conversation flow)

## Why

Slack can omit events during a disconnection, so messages may never reach the agent. MSG-1 saves events Gantry receives. Reconnect recovery covers messages Slack did not deliver live.

## Done when

1. **After reconnecting, eligible missed messages reach the normal message pipeline using a durable cursor for each conversation.**
2. **Messages received both live and through recovery do not cause duplicate agent work.**
3. **A failed recovery can resume without skipping messages, and existing sender and trigger rules still apply.**

## Risks

- Recovery depends on what the existing Slack token can read and what Slack still retains. Missing access leaves that conversation's cursor in place. Rate limits can delay recovery while live messages continue to arrive.
- An unfinished recovery can keep compact Slack message receipts past the usual 30 days. The existing settlement step still clears message content. Once the cursor passes the message, the existing expiry applies.
- The migration adds a table. It requires no destructive data change or new vendor.

## For the builders

### Done-when details

1. **Recover missed messages after reconnect.** Use the existing inbound Slack connection and route projection to find readable, registered channel and direct-message timelines and explicitly routed threads, pending the question in Notes. Key progress by app, authenticated Slack connection, raw channel ID, and thread root where applicable. Accounts sharing the same connection read each timeline once and use the normal routing fan-out. Seed an unseen scope when the inbound connection first observes its route, so enabling recovery does not start a historical backfill. On connect with an existing checkpoint, recover from it even after a process restart. In the end-to-end case `recovers missed Slack messages after reconnect from durable conversation cursors`, verify a registered channel and a direct message across a runtime restart. Include a reply in a routed thread and assert the original thread and Slack message IDs reach the real inbox and eligible agent turns. [Conversation history](https://docs.slack.dev/reference/methods/conversations.history/) and [thread replies](https://docs.slack.dev/reference/methods/conversations.replies/).
2. **Share the live message identity.** Run historical message creates through the MSG-1 Slack classifier and connection-bound inbox save. Keep the original Slack timestamp as an exact value. Use the existing create key `channel:ts` inside app, provider, and connection scope for live `message`, live `app_mention`, and history. Preserve existing route receipts and settle through the real inbox worker. The end-to-end case `admits a Slack message once from live delivery and history` feeds both arrival orders through the live and history intake boundaries and proves one admission and one model call per eligible route. The Postgres integration case proves an expired compact receipt survives while its exact scope still needs it and becomes eligible for normal expiry once that cursor advances.
3. **Resume an incomplete scan and apply normal rules.** For each scope, read a bounded timestamp range with a fixed upper bound. Follow every Slack page, respecting API pagination and exact timestamp boundaries. Advance the cursor only when every page is accounted for and every eligible item has a durable save or duplicate receipt. Treat failed requests, invalid continuation, and failed saves as unfinished. A normal live event or a prompt-context read is insufficient to advance recovery. Retry transient failures using bounded backoff and Slack's `Retry-After`. Keep one pass per inbound connection and cancel pending and in-flight recovery on socket loss, lease loss, or shutdown. Use the normal sender, trigger, mention, and attachment handling for ordinary historical messages. Bot messages and unsupported history entries follow the shared create filters. History must never synthesize slash commands, interactive callbacks, message edits or deletions, or immediate controls aimed at work that is active at recovery time. The end-to-end case `resumes a partial Slack history scan and applies live sender and trigger rules` fails after one page was saved, observes the old cursor, then resumes in the same connection. It proves the missed eligible input arrives, the earlier page produces no extra work, and blocked senders and untriggered group inputs cause no agent work. [Socket Mode lifecycle](https://docs.slack.dev/apis/events-api/using-socket-mode/).

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| T1 | Save live and recovered Slack messages once | One Slack message delivered through live and history intake starts one turn per eligible route. **Done when** both sources share one durable receipt. An unfinished replay keeps the compact receipt available for retries. About 7 hand-edited production files and 350–400 changed production lines. | 2 | `apps/core/src/domain/ports/inbound-events.ts`, `apps/core/src/adapters/storage/postgres/schema/inbound-events.ts`, `apps/core/src/adapters/storage/postgres/repositories/inbound-event-repository.postgres.ts`, `apps/core/src/adapters/storage/postgres/schema/migrations/*_slack_replay_cursors.sql`, `apps/core/src/adapters/storage/postgres/schema/migrations/meta/*_snapshot.json`, `apps/core/src/adapters/storage/postgres/schema/migrations/meta/_journal.json`, `apps/core/src/channels/channel-provider.ts`, `apps/core/src/channels/provider-account-channel-connect.ts`, `apps/core/src/app/bootstrap/channel-wiring.ts`, `apps/core/src/channels/slack/channel-message-ingest.ts`, `apps/core/test/integration/inbound-events.postgres.integration.test.ts`, `apps/core/test/harness/slack-replay-runtime.ts` (new), `apps/core/test/e2e/slack-replay.postgres.e2e.test.ts` (new) | End to end: `admits a Slack message once from live delivery and history`. Postgres: `retains a compact Slack receipt until its replay cursor passes it`, including scope isolation and monotonic advancement. Run `npm run db:migrations:check` and `npm run typecheck`. About 180–220 new test lines including shared setup. | MSG-1/T3, MSG-1/T10, MSG-1/T17, JOBRUNS-1/T1 | yes | |
| T2 | Recover Slack history on reconnect | Slack resumes missed inputs in the existing conversations after a disconnect. **Done when** recovery starts from persisted cursors after restart. A failed page resumes with the same sender and trigger rules. About 3 hand-edited runtime files plus the Slack install guide, and 300–400 changed production lines. | 1, 3 | `apps/core/src/channels/slack/channel-connect.ts`, `apps/core/src/channels/slack/channel-delivery.ts`, `apps/core/src/channels/slack/reconnect-replay.ts` (new), `docs/operations/slack-app-install.md`, `apps/core/test/harness/slack-replay-runtime.ts`, `apps/core/test/e2e/slack-replay.postgres.e2e.test.ts` | End to end: `recovers missed Slack messages after reconnect from durable conversation cursors` and `resumes a partial Slack history scan and applies live sender and trigger rules`. Reuse T1's runtime fixture and the existing case setups in `apps/core/test/e2e/teams-live-transport.postgres.e2e.test.ts`. Run `npm run typecheck` and `npm run check:architecture`. About 150–200 new test lines with shared setup. | T1 | yes | |

New moving parts: a Postgres table for verified Slack replay cursors (items 1–3) and a recovery loop owned by the existing Slack Socket Mode connection (items 1 and 3). Both reuse the MSG-1 inbox and worker.

## Notes

- **Scope and order.** T1 waits for JOBRUNS-1/T1 because that part owns the migration directory. On the merged schema, T1 alone generates the replay migration and its metadata with `npm run db:migrations:generate -- --name slack_replay_cursors`. The MSG-1 prerequisites supply Slack's bound save and route handoff, the completed-receipt sweep, and the existing duplicate-delivery proof. The two parts avoid PERMFLOW-1/T5's permission paths and guide references, including Slack permission delivery and blocks. The Slack install guide belongs to T2.
- **Shared seam.** T1 pins the connection-bound history save and cursor read, seed, and advance calls. The inbox validates the save scope and uses a monotonic compare-and-set for cursor advancement. Under the existing inbox save lock, reject history for a scope without a cursor and treat timestamps at or below the verified boundary as already covered. Scope the existing expiry exception to compact Slack create receipts above an enrolled timeline's cursor. Release the exception when coverage advances, or when the authoritative route projection removes the last route for that scope. T2 uses the same calls with host-bound app and connection identity.
- **Lifecycle and access.** Use live connection state for the recovery loop, with the existing inbound ownership checks. Refresh registered scope at connect and as routes change. Collapse repeated socket notifications, limit concurrent Slack reads, and let other readable scopes make progress when one scope is denied or rate-limited. A replay window is complete only after Slack confirms pagination is exhausted and all eligible creates are durable. Keep progress separate from prompt history hydration and its coverage markers. Log a safe failure reason and reuse the existing Slack history scopes in the install guide. [Slack install guide](../docs/operations/slack-app-install.md).
- **Verification.** Use the real Postgres inbox, admission, and runner in the shared fixture. Fake Slack responses, socket notifications, and model output. Reuse the Postgres runtime harness and the Slack Socket Mode test double patterns in `apps/core/test/unit/channels/slack.test.ts`. Run the integration suite for the changed repository with a disposable Postgres instance using `npm run test:integration:postgres -- apps/core/test/integration/inbound-events.postgres.integration.test.ts`. The named end-to-end cases run in the nightly Postgres lane. [Verification commands](../docs/architecture/current-verification-commands.md).

### Surface impact

| Surface | Impact |
|---|---|
| Runtime and Slack adapter | Changed. The inbound Socket Mode connection runs history recovery through the existing inbox. |
| Postgres and runtime projection | Changed. Postgres owns replay progress and receipt retention. Recovery reads the existing route projection. |
| Settings | Read-only/observable. Existing Slack connection, sender, and trigger configuration supplies the rules. |
| Control API, SDK, CLI, and MCP/admin | Unchanged by design. The Slack connection starts recovery automatically. |
| Docs and prompts | Changed. The Slack install guide describes access and limits. Existing Slack message handling supplies agent input. |
| Audit and events | Read-only/observable. Existing inbox and admission records show the outcome. Runtime logs record safe failure reasons. |
| Tests and verification | Changed. Three named runtime cases and one Postgres receipt retention case prove the story. |

### Question for the owner

Should reconnect recovery include replies in Slack threads without their own Gantry route, including older threads, or is it enough to recover channel and direct messages plus replies in explicitly routed threads?

I recommend starting with routed threads. Slack's channel history lists top-level messages, and fetching replies requires a parent timestamp. Finding replies in arbitrary older threads would require a wider history scan and more API calls after reconnect.

Owner answer (2026-12-11): Recover channel and direct messages plus replies in explicitly routed threads only. Do not scan older unrouted threads.
