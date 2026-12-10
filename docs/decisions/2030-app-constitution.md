---
status: accepted
confirmed_by: "Ashirwad Shetye"
date: 2026-12-11
stories: []
supersedes: ""
---

# App constitution

## Context

Forge plans no new story until the repo has an approved constitution. Gantry is a live app, so the constitution records the stack, layout and rules the code already follows, plus the defaults and roles the owner confirms. Three stories wait on it: the `send_notification` tool, the approval check for job notifications sent to another conversation, and Slack reconnect replay.

## Decision

`docs/product/CONSTITUTION.md` is Gantry's constitution. Every story plan, cold read and review checks its work against it.

## Consequences

- Plans that break a line in the constitution must name the line and get the owner's approval.
- Changing a default, role or architecture choice needs a new decision.
