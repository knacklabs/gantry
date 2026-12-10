---
name: Gantry Console
description: The V2 look for Gantry's browser onboarding and administrator Console.
colors:
  canvas: "#f2f1ee"
  surface: "#ffffff"
  surface-muted: "#f9f8f6"
  surface-strong: "#edebe7"
  text: "#1b1a18"
  text-secondary: "#555350"
  text-muted: "#8b8881"
  border: "#e6e4df"
  border-strong: "#d4d1cb"
  ink: "#1b1a18"
  ink-hover: "#302e2a"
  ink-on: "#f7f6f4"
  status-success: "#5d7f58"
  status-success-soft: "#e2ebdf"
  status-attention: "#1c5c46"
  status-attention-soft: "#dceee6"
  status-idle: "#8a6a3c"
  danger: "#a85439"
  danger-soft: "#f2e0d8"
  focus-ring: "#2f6b55"
  canvas-dark: "#131211"
  surface-dark: "#1d1c1a"
  surface-muted-dark: "#242220"
  surface-strong-dark: "#2b2926"
  text-dark: "#f0eeea"
  text-secondary-dark: "#b5b1aa"
  text-muted-dark: "#807c75"
  border-dark: "#2c2a27"
  border-strong-dark: "#3b3833"
  ink-dark: "#f0eeea"
  ink-hover-dark: "#ffffff"
  ink-on-dark: "#1b1a18"
  status-success-dark: "#84a87e"
  status-success-soft-dark: "#222b20"
  status-attention-dark: "#5fae8c"
  status-attention-soft-dark: "#14251e"
  status-idle-dark: "#c0985f"
  danger-dark: "#c97f63"
  danger-soft-dark: "#32231d"
  focus-ring-dark: "#6fbb99"
typography:
  display:
    fontFamily: "Schibsted Grotesk, DM Sans, system-ui, sans-serif"
    fontSize: "2.266667rem"
    fontWeight: 700
    lineHeight: 1.05
  heading:
    fontFamily: "Schibsted Grotesk, DM Sans, system-ui, sans-serif"
    fontSize: "1.666667rem"
    fontWeight: 700
    lineHeight: 1.1
  section:
    fontFamily: "DM Sans, system-ui, sans-serif"
    fontSize: "1.266667rem"
    fontWeight: 600
    lineHeight: 1.2
  entity:
    fontFamily: "DM Sans, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.3
  ui:
    fontFamily: "DM Sans, system-ui, sans-serif"
    fontSize: "0.866667rem"
    fontWeight: 400
    lineHeight: 1.5
  meta:
    fontFamily: "DM Sans, system-ui, sans-serif"
    fontSize: "0.766667rem"
    fontWeight: 400
    lineHeight: 1.45
  micro:
    fontFamily: "DM Mono, ui-monospace, monospace"
    fontSize: "0.633333rem"
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: "0.08em"
rounded:
  sm: "0.25rem"
  md: "0.375rem"
  lg: "0.5rem"
  panel: "11px"
spacing:
  sidebar: "232px"
  sidebar-collapsed: "58px"
  header: "52px"
  panel-header: "58px"
  table-row: "3.375rem"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink-on}"
    rounded: "{rounded.md}"
  button-primary-hover:
    backgroundColor: "{colors.ink-hover}"
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.panel}"
  page:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.text}"
  status-on-shift:
    backgroundColor: "{colors.status-success-soft}"
    textColor: "{colors.status-success}"
  status-danger:
    backgroundColor: "{colors.danger-soft}"
    textColor: "{colors.danger}"
---

# Gantry Console design

## Overview

Gantry is an administrator tool for running AI employees. The V2 look is calm, warm and dense: a warm paper-grey canvas, white panels, near-black ink for primary actions, and quiet green for healthy status. Onboarding and the Console share this one system. The approved Console reference is `feat/onboarding-ui-v2` at `286902ecc`; its captured screens live in `docs/design/CONSOLE-1/`. Every page supports light and dark themes and respects reduced motion.

## Colors

- **Canvas** (`canvas`) is the page background. **Surface** is panels, cards and dialogs. Use `surface-muted` for inset areas and `surface-strong` for hover and selected rows.
- **Ink** is the only primary-action colour: near-black on light, near-white on dark. No brand-colour buttons.
- **Status:**
  - `status-success` means on shift, connected or healthy.
  - `status-attention` means waiting on you.
  - `status-idle` means paused.
  - `danger` means errors and destructive actions.
  - Each has a `-soft` background for badges.
- **Text:** `text` for primary content, `text-secondary` for descriptions, `text-muted` for metadata and placeholders.
- **Dark theme** uses the `-dark` values one to one. Never invert colours ad hoc.

## Typography

- **Schibsted Grotesk** (bold) for display and page titles.
- **DM Sans** for all interface text.
- **DM Mono** for small uppercase eyebrows, panel titles and table headers.
- The fonts are packaged locally through Fontsource, so nothing loads from the internet.
- The scale is fixed: display, heading, section, entity, ui, meta and micro. Don't introduce sizes outside it.

## Layout

- **Console frame:**
  - The left sidebar is 232px wide and collapses to 58px, showing icons with tooltips. It has a frosted-glass surface.
  - The 52px header holds the theme and full-screen toggles.
  - Content scrolls under the header.
- **Navigation** has four groups: Today, Employees, Workspace and Runtime, with Profile and Authentication & Access in the account footer.
- **Pages** start with a page header (eyebrow, display-font title, one-sentence description, a primary action on the right), then panels or a card grid.
- **Below 768px** the Console uses the phone layout with its menu dialog. It doesn't block small screens.
- **Onboarding** sits outside the Console frame, with its own 266px left rail.

## Elevation & Depth

- Elevation is flat:
  - panels use a 1px hairline shadow (`0 1px 2px rgb(27 26 24 / 5%)`)
  - popovers and dialogs use a soft drop shadow (`0 24px 48px -20px rgb(27 26 24 / 30%)`)
  - lifted cards use `0 18px 34px -22px rgb(27 26 24 / 34%)` on hover
- Dark theme shadows use black at higher opacity.
- Motion uses `cubic-bezier(0.2, 0.7, 0.2, 1)` and short durations, and is removed under reduced motion.

## Shapes

- Panels and cards use an 11px radius. Controls use 6px (`md`); small chips and badges use 4px (`sm`).
- Borders are 1px `border`, or `border-strong` for inputs.
- Status dots are 6–8px circles.

## Components

- **Panel:** surface background, 11px radius, 58px header with a DM Mono uppercase title.
- **Data table:** DM Mono uppercase headers, 3.375rem rows, real links for row navigation.
- **Card grid** (Skills, MCP servers): glass cards with name, description, source and a "Manage →" link. Details open in a dialog with tabs, and the selection lives in the URL.
- **Status badge:** a soft background with matching text and a dot. Use "On shift" or "Paused" for employees.
- **Workflow map:** three fixed columns ("Comes in from", the employee, "Can reach") on a dotted background. Nodes are buttons that open the matching tab. It is not draggable.
- **Toasts:** Sonner, used directly.

## Do's and Don'ts

- Do reuse these tokens. Don't add a second colour or type system or new font families.
- Do keep primary actions in ink. Don't use colour for emphasis beyond status.
- Do keep copy short and plain, in sentence case, with no jargon or IDs in headings.
- Don't change onboarding's look when changing the Console, or the Console's when changing onboarding.
- Don't block phones. Don't fake data in empty states: show the real empty state with its next action.
