# ONBOARDING-SAY-HELLO design: step 4 from the requested branch

`say-hello.html` is a static mockup of the step 4 (Say Hello) content at 1440x900. Open it in a browser. The "Toggle theme" button switches between light and dark. `say-hello-light.png` and `say-hello-dark.png` are screenshots of it at 1440x900, taken with reduced motion on, so the green bar is still.

It copies the layout, sizes, colours, copy and motion of `apps/web/src/features/onboarding/steps/say-hello-step.tsx` and `onboarding.css` on the `feat/onboarding-ui-v2` branch.

## What it shows

- **A · Waiting for the Slack message.**
  - Heading "Ping Alex" (the employee's name). The text under it is "Open the selected Slack conversation and send this exact message from the approver account. Gantry waits here until it lands."
  - A dashed box holds the exact message to send, `@Alex are you there? · GANTRY-…`, with a Copy button. The message is ready when the step opens. Nobody presses a button to make it.
  - Below it are the Gantry mark (a 3 by 3 grid with the last cell in green) and a thin green bar that moves from left to right.
  - The status line reads "Waiting for your Slack message".
  - "Open the console" stays disabled.
- **B · Reply arrived and setup finished.**
  - The bar is gone, and the status line shows a check mark and "Ready".
  - "Open the console" is enabled.

## Other states (same card, only the status line and button change)

- "Preparing your Slack message…" in the box and on the status line while the message is made.
- "Message received", with a check mark, once Gantry sees the message in Slack. The bar keeps moving until setup finishes.
- "This challenge expired", with a "Retry with a new challenge" button. The bar keeps moving.
- "The verification run failed", with a "Retry runtime update" button, if the last setup update fails after the reply.

## Notes

- The message is longer than on the requested branch, because Gantry's code today is `GANTRY-` plus 32 characters. It wraps onto two lines inside the box instead of being cut off.
- The green comes from the requested branch: `#1c5c46` in light and `#5fae8c` in dark. The rest of onboarding keeps its own colours.
- With reduced motion on, the bar and the card's entrance do not move.
- The left step list and its small progress picture are not shown. They stay as they are today.
- All text is 12px or larger.
