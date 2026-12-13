# Make console dialogs fit their content

2 parts · Risks: none · New moving parts: none

## What changes for you

- Console dialogs use consistent sizes, spacing, corners and footer layouts.
- Dialog content scrolls within the screen, and footer buttons wrap or stack when needed.

Design: none (only the layout and labels of existing dialogs change, with the same screens and actions)

## Why

Dialogs have inconsistent sizes, and their content and controls can extend beyond the panel.

## Done when

1. **Dialog content and controls remain inside the panel at narrow and wide screen sizes.**
2. **Long dialog content can be scrolled, and all footer buttons remain usable.**
3. **Console dialogs use the shared size variants and consistent styling.**
4. **Button labels have no trailing periods.**
5. **The pull request includes light and dark screenshots as attachments.**

## Risks

Risks: none

## For the builders

### Done-when details

1. In the existing employee tabs browser test, open the access editor and the availability confirmation at 360 × 640 and 1280 × 800. Check that the panel fits the viewport, the title clears the close control, and neither the body nor the footer overflows horizontally. Check the action bounds and cancel back to the opener. Include the access editor’s help text alongside its buttons. Open both access editor views, Connect existing sources and capabilities. In the sources view, the Skills and MCP servers tab buttons wrap or shrink so the body never scrolls sideways at 360 px.
2. In the MCP connect browser test, expand Advanced on a short screen. Scroll inside the dialog to the last field without moving the page. Reach the footer’s Close and Connect server buttons by keyboard, close and reopen, then complete the existing connection and attachment flow. Check that wrapped or stacked actions remain fully readable and clickable, including in the attachment picker.
3. Use the same sizing and footer rules for ordinary dialogs and alerts. In the existing MCP attachment flow, compare the server detail, employee picker and detach confirmation on a wide screen and a phone. Check rendered width limits, panel corners, content insets and footer alignment against the shared variants. W1 moves the employee dialogs (access editor, role assignment, create flow, role editor and status dialog) onto the shared variants and removes their local widths. W2 does the same for the operations dialogs. Review all centered callers for local width and footer overrides, including the ready provider form where three actions must wrap even on desktop if their row exceeds the panel width.
4. In the employee test from item 1, check the visible action labels including Cancel, Save capabilities and the availability action. Audit console dialog buttons in both parts and remove sentence-ending periods at the source. Keep explanatory sentences, user-provided names and progress ellipses intact.
5. Attach light and dark screenshots of the finished dialogs directly to the pull request. Show the same open state in both themes, including the footer at narrow width and the panel at desktop width. Verify the attachments open from the pull request. This is a review check, separate from automated layout coverage.

## Tasks

| ID | Name | What it delivers | Covers | Scope | Tests | After | User-facing | Developer |
|---|---|---|---|---|---|---|---|---|
| W1 | Employee dialogs fit the screen | Employee forms and confirmations stay inside the panel and use the shared sizes. Phone navigation keeps its size. Action labels have no final period. | 1, 3, 4 | `apps/web/src/ui/primitives/dialog.tsx`, `apps/web/src/ui/primitives/alert-dialog.tsx`, `apps/web/src/styles.css`, `apps/web/src/features/agents/routes/agent-create-route.tsx`, `apps/web/src/features/agents/components/role-editor-dialog.tsx`, `apps/web/src/features/agents/detail/agent-role-assignment.tsx`, `apps/web/src/features/agents/detail/agent-status-dialog.tsx`, `apps/web/src/features/agents/detail/tabs/agent-access-tab.tsx`, `apps/web/src/features/agents/components/agent-setup-catalog.tsx`, `apps/web/src/app/app-shell.tsx`, `apps/core/test/e2e/console-employee-tabs.postgres.e2e.test.ts` | Extend the employee tabs walk with “Employee dialogs fit both widths, use the shared sizes and show plain action labels” (1, 3, 4). | - | Yes | |
| W2 | Long console dialogs keep actions within reach | Operations dialogs use the shared sizes and footer layout. Long forms scroll and actions remain usable. Both themes are visible on the pull request. | 2, 3, 5 | `apps/web/src/features/operations/routes/provider-dialogs.tsx`, `apps/web/src/features/operations/routes/mcp-connect-server-dialog.tsx`, `apps/web/src/features/operations/routes/mcp-server-detail.tsx`, `apps/web/src/features/operations/routes/mcp-agent-attachments-dialog.tsx`, `apps/web/src/features/operations/routes/skills-admin-dialogs.tsx`, `apps/web/src/features/operations/routes/skill-detail-dialog.tsx`, `apps/web/src/features/operations/routes/skill-attachments-dialog.tsx`, `apps/web/src/features/operations/routes/skill-install-attachments.tsx`, `apps/core/test/e2e/console-mcp-connect.postgres.e2e.test.ts`, `apps/core/test/e2e/console-mcp-attachments.postgres.e2e.test.ts` | Extend the connect success case with “Advanced fields scroll and footer actions work” (2) and the attachment walk with “Details, picker and confirmation share panel styles” (3). Check light and dark pull request attachments (5). | W1 | Yes | |

New moving parts: none

## Notes

- Extend the existing primitives. W1 owns the shared `size` prop on both content components and the shared footer styles, including a layout for full-width footers with status text. Use existing console tokens and map current widths to named sizes. Exercise both primitives through the employee flow before W2 adopts them. Default callers inherit the changes.
- Keep drawers, phone navigation and the full-screen workflow map at their current dimensions. Phone navigation in `app-shell.tsx` is a non-drawer caller today, so W1 passes `drawer` to it; it must not inherit the centered dialog's height limit or size variants. Preserve form submission, focus return, pending states and the existing scroll regions for tables and file previews. Limit wrapping changes to dialog actions.
- No started part of another story reserves these paths. W1 has ten and W2 eight hand-edited production files. Estimate about 250–350 changed lines for W1 and 300–400 for W2, including about 75 and 120 new test lines respectively. Reuse the signed-in browser setup and existing journeys. Keep screenshot files out of the repository.
