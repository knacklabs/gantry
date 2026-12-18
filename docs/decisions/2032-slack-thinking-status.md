---
status: accepted
confirmed_by: "Ashirwad Shetye"
date: 2026-12-18
stories: [SLACK-LIVE-1]
---

# Slack shows a thinking status and an early seen reaction

Amends 0110 decision 1. Points 2 and 3 of 0110 still hold.

## Context

0110 decision 1 said Slack bots cannot show typing, so Slack declared
`typing: none` and used only reactions and the progress card. Slack now offers
`assistant.threads.setStatus`, a status line such as "is thinking…" for AI apps.
People also cannot tell that the employee saw a message: the seen reaction came
only when the turn started, after name lookup, file download and the quiet
window.

## Decision

1. Slack declares `typing: 'expiring'`. It is delivered as the Slack thread
   status "is thinking…", in the thread where the reply will appear. Slack
   documents it for direct message threads and AI app panel threads. In channel
   threads the adapter tries once and Slack may refuse it. A direct message
   outside a thread gets no line, because Slack would open a new thread for it.
   One status owner per Slack adapter writes the line for typing and progress.
   Progress text wins while it is active. A refresh is throttled to 30 seconds,
   and no refresh happens after the app posts into the thread.
2. The seen reaction is added when a message the employee will answer arrives,
   using the same rule as the turn. A message the employee will not answer gets
   none.
3. The swap from seen to running after five seconds is removed for every
   provider. Seen stays through the reply.
4. When Slack refuses the status with any code except `ratelimited`,
   `internal_error`, `fatal_error`, `service_unavailable` or `request_timeout`,
   the adapter logs one warning and skips the status for 10 minutes. It skips
   it for the whole account on `missing_scope`, `not_allowed_token_type`,
   `invalid_auth`, `token_revoked`, `account_inactive` and
   `team_access_not_granted`, and for the channel otherwise. After 10 minutes
   it asks Slack again, so a reinstall works without a restart. Transient codes
   and errors without a Slack code are never latched.
5. `assistant:write` is an advisory scope, never required. New apps also turn
   on Agents & AI Apps (`features.agent_view`).

## Consequences

- Slack documents that the method behind the line will be replaced by a newer
  one, and that `chat:write` alone may soon be enough. If Slack stops showing
  the line in some places, the refusal latch skips it, and a later change can
  move to the newer method. The method stays behind one file,
  `apps/core/src/channels/slack/thread-progress-status.ts`.
- Direct messages open in the Agents & AI Apps side panel once the feature is on.
- Existing workspaces keep working and get the early reaction. They get the
  line after one app update, described in `docs/operations/slack-app-install.md`.
