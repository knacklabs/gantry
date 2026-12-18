---
reader: claude (opus), a subagent of this Claude Code session because the reader is this session's tool
read_at: 2026-12-14T07:59:14.909566+00:00
seconds:
read_hash: 5395b45e5b60bd914052fbf345c07f4eb4c49cdf
round: 2
passed: yes
doc_seen: 5395b45e5b60bd914052fbf345c07f4eb4c49cdf
spec_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
notes_seen: cd7562955c1006d404c6812670af3af41bc4db0b
answers_seen: e69de29bb2d1d6434b8b29ae775ad8c2e48c5391
conversation:
session:
loop_choice:
loop_reason:
read_bar: narrow
---
# Cold read notes

Written by `forge read`. Under every blocking finding, write one disposition line, amend the
doc, then run `forge read <doc>` again until a round has no blocking notes. Notes marked
`Advisory:` are recorded without requiring a disposition or another round:

- `Disposition: cut` when the edit only removes or narrows plan text;
- `Disposition: defer` when the item moved to the spec's Out of scope;
- `Disposition: keep <one-line reason>` otherwise.

If a repair would add a table, column, flow, sign-in or question, defer it or ask the owner.

A finding inside What counts is cut or deferred. Keep one only when it falls outside that boundary
or is factually wrong or not worth the change, and give as the reason the Leave out line, the
missing Raise line, the cited fact that disproves it, why it is not worth the change, or the
human's `Decided:` line.

Only a genuine trade-off goes to the human, as a question with options.

## Round 1

1. Blocking: T3 shows the oldest 100 messages under "Recent messages", not the newest.
   Raise: Functional. The plan tells T3 to use ConversationControlService.listMessages (apps/core/src/application/conversations/conversation-control-use-cases.ts:65-88). That calls MessageRepository.listMessages. In apps/core/src/adapters/storage/postgres/repositories/domain-repositories.postgres.ts:1436-1486 it runs listMessagePage(input, false), which sorts by createdAt ascending, then id ascending, with .limit(input.limit ?? 100). The panel on apps/web/src/features/operations/routes/conversation-detail-route.tsx:81 is titled "Recent messages". Once a conversation passes 100 messages, it shows the first 100 forever and never the latest. listRecentMessages already exists on the port (apps/core/src/domain/ports/repositories.ts:306, Postgres domain-repositories.postgres.ts:1444). It takes the newest page and reverses it into ascending order. The plan does not name it, and gives no limit or paging rule. The planned test seeds a few messages per conversation, so it passes while this is broken.
   Case: normal use - an AI employee installed in an active Slack channel passes 100 messages within days, and opening it shows weeks-old messages.
   Gain 4, Work 2, Harm 2
   Disposition: keep T3 now reads the newest 50 messages with listRecentMessages, oldest to newest, and the test seeds 51 to prove it.

2. Blocking: T2 and T3 tell the builder to keep list filters, sort and search, reuse the existing data and drop invented fields. The filters run on fields and values that the real data does not have, and the files that define them are outside Scope.
   Raise: Plan gap. Conversations: T3 must reuse GET /ui/api/conversations "and its existing response". That response is built by browserConversationToResponse (apps/core/src/control/server/routes/provider-conversation-mappers.ts:146-156) and returns only id, providerAccountId, kind, title, status, createdAt and updatedAt. Status comes from the domain as 'active' | 'archived' | 'disabled' (apps/core/src/domain/conversation/conversation.ts:18). The list T3 must keep filters on status 'active' | 'quiet' | 'blocked', sorts by name | provider | activity | status with activity as the default, and searches name provider agent (apps/web/src/features/operations/operations-search.ts conversationSearchSchema; apps/web/src/features/operations/routes/conversations-route.tsx:24-31,60-66). "Quiet" and "blocked" can never match. The default sort and the search use fields the response lacks: activity, provider name, agent. Jobs: real JobStatus is active | paused | running | cancelled | completed | dead_lettered (apps/core/src/domain/job-types.ts:6-12). Job has no agent name field. apps/web/src/features/runtime/runtime-search.ts jobSearchSchema allows only status enabled | paused | blocked and sort name | status | agent | nextRun, and turns any other value into 'all' through .catch. So "enabled" matches no real job, and a real status cannot be selected. operations-search.ts is not in T3's Scope and runtime-search.ts is not in T2's Scope. The builder must either edit files outside Scope, invent status mappings and metadata the plan forbids, or ship filters that match nothing.
   Case: normal use - an owner picks the Jobs "enabled" filter, or opens Conversations with its default sort by last activity.
   Gain 4, Work 2, Harm 2
   Disposition: keep T2 and T3 now rebuild filters, sort and search on the stored fields, with runtime-search.ts and operations-search.ts added to their Scope.

## Round 2

No findings.
