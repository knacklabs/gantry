---
status: proposed
confirmed_by: ""
date: 2026-12-13
stories: [TURN-2]
---

# Shared steering protocol and confirmation boundary

## Context

Both engines need the same rules for messages that arrive during a turn.
TURN-1 owns the durable record of which command reached the model.
This part supplies the shared protocol before the engine and host parts adopt it.

## Decision

One continuation item has a command id, an ordered list of message identities,
and `renderedText` for the whole batch. Each identity has `messageId` and
`providerRef`. A null provider reference means the channel has no native reply
reference. The inbox never changes `renderedText`.

`SteeringInbox.takeForStep()` moves pending items to one in-flight batch.
Each item's text gets one wrapper from `STEERING_FRAMING`.
`confirmStep()` marks the commands delivered only after the model step starts.
`delivered()` returns confirmed command ids. No second durable read record exists.
A crash before confirmation leaves the TURN-1 claim unread.

`takeForNextTurn()` returns raw items and the newest message of the newest
command as `followupReplyTarget`. These items stay in flight until confirmation.
The output frame carries that target. `MessageSendOptions.replyTo` uses the same
identity shape. The channel applies it to the first message of the fallback reply.

`close(reason)` returns pending and in-flight items in arrival order and refuses
new input. Both the file sentinel and the inline callback carry
`{reason: 'stop' | 'end'}`. The host keeps unread stopped items as history and
releases unread ended items for the next turn. The inbox does not own storage.

The conformance kit drives each engine through its model or SDK boundary.
Each engine registers it for both the subprocess runner and inline lane.
It covers one tool, parallel tools, final text, stop during tools, a crash before
confirmation, and exclusion of subagents and scheduled runs.

## Consequences

This part adds no engine hook or channel send path. The later parts adopt the
protocol and remove the Claude gate. Until that adoption, the existing transport
text field remains in use. The new metadata fields are optional on the shared
transport envelope so the intermediate commit compiles with those callers.
The inbox requires the complete new shape and has no text fallback.
The host part must forward `messages` and `renderedText` through its queue and
write `stop` for a requested stop. Other closes use `end`.
