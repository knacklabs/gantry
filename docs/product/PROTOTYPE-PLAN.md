---
status: draft
date: 2026-12-11
---

<proposed_plan>

# Prototype plan: create an AI employee and control its access

## Summary

This prototype answers one question: can an administrator create an AI employee, inspect its access, and pause new work through the browser?

Use the current Gantry app in a separate test install. Use Slack because current browser onboarding can complete only through Slack. No new app or screen is required for this proposal.

The administrator owns access. The employee receives work through its installed conversation and acts within the authority that a person grants.

### Sources and limits

- The [product brief](./BRIEF.md) names administrator control and a full audit trail as product needs.
- The [constitution](./CONSTITUTION.md) defines administrator authority, retained history, and the current stack.
- The [onboarding spec](../specs/v2-first-agent-onboarding.md) defines the current Slack completion path.
- [DESIGN.md](../../DESIGN.md) defines the shared Console and onboarding design.

This proposal covers a smaller question than the product brief's full Teams approval and offboard video. It does not replace that goal.

### Approach

Reuse the current app. This gives the owner real setup, access, and audit results with no duplicate interface.

A static mock takes less setup but cannot prove authority or message delivery. A new prototype app duplicates current screens and adds work before we know the gap.

## Exact UX Contract

### Preparation

Use a separate test install with its own Postgres database, a test Slack workspace, and an approved model alias. Use no customer data.

The operator supplies credentials through the current secret controls. The browser must not display secrets in the review evidence.

Use one administrator, one employee named "Prototype assistant", one Slack conversation, and one permitted human approver. No live Slack action occurs in this documentation fix.

### Walkthrough

1. Open `/ui/onboarding` as an administrator. Enter the employee name and job title at "Create your first AI employee".
2. Complete "Create Employee", "Connect Workspace", and "Assign Work". Select Slack and the test conversation. Select its human approver.
3. Complete "Say Hello" with the real challenge and reply. Continue only when the app shows "Setup complete".
4. Open the employee from `/ui/agents`. Inspect "Overview", then "Access". Show "Connected" and "Capabilities" and explain the difference.
5. Open "Settings" and select "Disable AI employee". Review the confirmation, then confirm. Inspect the "paused" status and retained "Audit" view.

The access explanation uses the current copy: "Reviewed sources make tools visible. They do not grant authority by themselves."

No capability grant is required for this walkthrough. If access is empty, show "No sources connected." and "No capabilities allowed."

The disable dialog states: "New sessions and delegation will be rejected." It also states: "Work already running is not cancelled."

The employee replies to the setup challenge in the selected Slack conversation. After disable, the runtime rejects new sessions and delegation. Disable does not prove immediate cancellation or offboard.

### Blocked and error states

Use the app's current validation and retry controls. Never replace a failed setup step with a mock success or a timer.

An empty discovery result leaves workspace setup incomplete. An expired challenge needs a fresh challenge. A failed runtime projection cannot complete verification.

If disable fails, retain the current status and show the current error: "Availability could not be updated. Try again."

Record the blocked step and its visible error for the owner. Do not add a bypass or change runtime behavior in this fix.

## Implementation Changes

This fix adds only this plan. It changes no runtime behavior, settings, interfaces, dependencies, or tests.

After plan approval, a separate prototype task can prepare the test install and perform the walkthrough. Plan approval alone does not authorize deployment or live channel checks.

Reuse these current surfaces:

- `apps/web/src/features/onboarding/steps/registry.ts` for step titles and screens.
- `apps/web/src/features/agents/detail/tabs/agent-access-tab.tsx` for access and empty states.
- `apps/web/src/features/agents/detail/agent-status-dialog.tsx` for disable behavior and error copy.
- `apps/web/src/features/agents/detail/agent-detail-tabs.tsx` for Console navigation.

Postgres retains the real setup, desired state, conversation installation, messages, and audit records through their current owners. Credentials use current secret stores and references.

The browser's identity draft remains local to its tab. It grants no authority. The prototype introduces no durable record or runtime-only authority.

## Acceptance Criteria

For this documentation fix:

- This file contains the proposed prototype, its limits, and the review checks.
- The owner explicitly approves this file. Approval of the constitution does not satisfy this criterion.

For a later prototype review:

- The administrator completes the walkthrough without terminal commands or manual edits to `settings.yaml`.
- The real challenge and reply establish Slack readiness.
- The owner can identify the employee's conversation, approver, connected sources, and allowed capabilities from current views.
- Disable rejects new sessions and delegation while the employee's history remains available.
- The owner records whether the prototype answers its question and names any blocked step.

Measure complete steps and time from browser login to completion. The baseline is unmeasured. The proposed target is all five steps without operator help.

Review the result with the owner at the end of that walkthrough. A failed result calls for a named repair or a smaller scope.

## Test Plan

For this docs-only fix, check source claims, relative links, plain language, and the explicit draft approval state. Run the current architecture check.

No new automated test is needed because this fix changes no runtime behavior. Leave the automated suites to pull request CI.

The later prototype task must record each walkthrough result. Current onboarding evidence includes `apps/core/test/e2e/onboarding-verification.postgres.e2e.test.ts`.

This plan claims no successful runtime demonstration. Live Slack checks require the owner's request. If the walkthrough exposes a defect, record it for a separate bounded repair.

## Surface Impact Matrix

This matrix describes the documentation fix, not an implementation approval.

| Surface | Status | Reason |
| --- | --- | --- |
| Runtime behavior | Unchanged by design | The plan reuses current behavior and adds no code. |
| `settings.yaml` | Unchanged by design | This fix changes no install configuration. |
| Postgres/runtime projection | Unchanged by design | No schema, data, or projection change is required. |
| Control API | Unchanged by design | No endpoint or request changes. |
| SDK/contracts | Unchanged by design | No public type or SDK changes. |
| CLI | Unchanged by design | The proposed person-facing walkthrough uses the browser. |
| Gantry MCP tools/admin skill | Unchanged by design | No tool or authority change. |
| Channel/provider adapters | Unchanged by design | Slack uses the current adapter. |
| Docs/prompts | Changed | Add this prototype plan. Agent prompts remain unchanged. |
| Audit/events | Read-only/observable | The later walkthrough inspects current audit evidence. |
| Tests/verification | Changed | Check this document and source links. No test code changes. |

## Locked Decisions

These are proposed choices for owner approval, not accepted product decisions.

- Scope: one current browser path, from first setup to disable and audit inspection.
- Channel: Slack for this prototype. Teams remains outside its scope because current browser onboarding cannot complete through Teams.
- Design: the current Gantry V2 screens, with their current light, dark, phone, and accessibility behavior. No redesign.
- Authority: only the administrator changes access. The employee never grants itself access.
- Agent scope: the agents skill's simplest-shape and real-result principles apply. This plan changes no agent loop, memory, tools, or reply policy.
- New moving parts: none. No mock backend, new datastore, dependency, job, or workflow.
- Outside scope: Teams onboarding, approval-card changes, offboard, production deployment, and repairs owned by other tasks.

## Owner Approval

Status: awaits owner approval. No owner approval of this prototype plan is recorded.

The accepted [constitution decision](../decisions/2030-app-constitution.md) covers the constitution only.

After the owner reviews this file, record their exact approval and the approved scope. Until then, the fix's Done-when remains unmet.

</proposed_plan>
