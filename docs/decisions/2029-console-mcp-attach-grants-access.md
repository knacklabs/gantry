---
status: accepted
confirmed_by: "Ashirwad Shetye"
date: 2026-12-10
stories: []
supersedes: ""
---

# Console MCP attach grants access

## Context

Decision 0020 keeps MCP source inventory separate from action authority: connecting or binding an MCP server grants no tool calls, and authority comes only from a reviewed semantic capability that a person approves. In practice an administrator who attaches an MCP server to an AI employee in the Console expects the employee to use it, but the employee still cannot run any of its tools. The redesigned Console (CONSOLE-1) attaches employees while connecting a server, and the owner wants that attach to work.

## Decision

An administrator attaching an MCP server to an AI employee through the Console's browser admin routes counts as the reviewed approval. That attach grants the employee one semantic capability (`mcp.<name>.<hash>`) whose implementation binding is the server's reviewed `allowedToolPatterns`. A server with no allowed tool patterns grants nothing. Detaching, disabling, reconnecting or rolling back revokes that capability on every path.

Every other attach path keeps decision 0020 unchanged. This covers sources an AI employee requests in chat (`request_mcp_server` and the approved agent request), settings-file reconciliation and access-document replacement. On those paths the employee still asks for each capability and a person approves it.

## Consequences

- This narrows decision 0020 for one path only: the Console administrator's attach. Chat-requested sources still need per-capability approval, and the existing authoring test keeps proving that.
- The grant follows the server's `allowedToolPatterns`. Narrowing those patterns narrows what the employee can run, and the Console must show them before attach.
- Revocation stays broad on purpose. Removing access on any path is safe; granting it is limited to the administrator's explicit action.
