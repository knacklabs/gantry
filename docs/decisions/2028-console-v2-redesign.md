---
status: accepted
confirmed_by: "Ashirwad Shetye"
date: 2026-12-10
stories: []
supersedes: ""
---

# Console v2 redesign

## Context

Browser onboarding shipped in the V2 look (ONBOARD-2), but the Console after it
still uses the older layout. The owner reviewed the redesigned Console on
`feat/onboarding-ui-v2` (commit `286902ecc`, 2026-09-23) and wants the Console
to match it.

That design contradicts two approved records:

- the DESIGN-1 canvas (approved 2026-08-26), which shows one Directory for
  people and AI employees and employee tabs Overview, Access, Audit, Approvals
  and Usage;
- the confirmed Agents Web UI spec, whose Information Architecture and Agent
  Detail sections give the employee page the sections Overview, Instructions,
  Access and Settings, with Version history and Disable or Enable in the
  header.

The reference branch also removes Console pages from the navigation, blocks
screens under 768px, and drops the onboarding reminder.

## Decision

The `console-v2-redesign` spec, built from `feat/onboarding-ui-v2` at
`286902ecc`, is the Console's design. For the shell, Roster, AI employee
detail, Skills, MCP servers and People pages it replaces the DESIGN-1 canvas
and the Agents Web UI spec's Information Architecture and Agent Detail
sections. Everything else in the Agents Web UI spec, including creation,
roles and access language, still applies.

The redesign keeps two things the reference drops: the onboarding reminder
banner and the phone layout (owner, 2026-12-10). Pages that leave the
navigation keep their routes.

## Consequences

- The Console is rebuilt on current main as one story of small tasks
  (CONSOLE-1). The reference branch is a reference only, and stays on GitHub
  until the story is done.
- People and AI employees stay on separate pages; the combined Directory from
  DESIGN-1 and roadmap item DIR-UI-1 is not built by this work.
- The employee page gains a workflow map using `@xyflow/react`, a new web
  dependency, and new browser endpoints for the map and the two profile files.
- The MCP capability-grant bug found on the reference branch ships first as
  its own fix, not inside the redesign.
- The redesign adds no database migration.
