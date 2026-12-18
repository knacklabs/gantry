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
In apps with `features.agent_view`, Slack instead shows the session state: "is
working" while the session is processing. Slack does not end that state when the
app posts a message, and the old method's empty clear did not end it either.
The session method `agents.sessions.setStatus` sets it directly.
People also cannot tell that the employee saw a message: the seen reaction came
only when the turn started, after name lookup, file download and the quiet
window.

## Decision

1. Slack declares `typing: 'expiring'`. It is delivered as the agent session
   status `processing` through `agents.sessions.setStatus`, in the thread where
   the reply will appear. At the end of every turn, after the reply is
   delivered, the session is set `active`. A turn that ended cannot be set
   processing again by a late heartbeat; the next message in the thread starts
   a new turn. If Slack answers `unknown_method`, `not_allowed` or
   `feature_disabled`, the adapter uses `assistant.threads.setStatus` with the
   text "is thinking…" (and an empty text to clear) for 10 minutes, then tries
   the session method again. Slack
   documents it for direct message threads and AI app panel threads. In channel
   threads the adapter tries once and Slack may refuse it. A direct message
   outside a thread gets no line, because Slack would open a new thread for it.
   One status owner per Slack adapter writes the line for typing and progress.
   The session method carries no text, so progress copy is not shown there; a
   terminal failure text is posted to the thread as a message. Processing is not
   refreshed, because the session stays processing until it is set active. Only
   the old method's text line is refreshed, every 30 seconds.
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

- Slack replaced the old method with the session method, which needs only
  `chat:write`. Every status call is logged with its method, status and
  result. The methods stay behind one file,
  `apps/core/src/channels/slack/thread-progress-status.ts`.
- Direct messages open in the Agents & AI Apps side panel once the feature is on.
- Existing workspaces keep working and get the early reaction. They get the
  line after one app update, described in `docs/operations/slack-app-install.md`.
