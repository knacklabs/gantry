# ONBOARD-3 design: Assign Work with several Slack channels

`assign-work.html` is a static mockup of the new step 3 at 1440x900. Open it in a browser. The "Toggle theme" button switches between light and dark. `assign-work-light.png` and `assign-work-dark.png` are screenshots of it at 1440x900. It uses the colours, type and pill shapes from `docs/reference/onboarding/gantry-onboarding-v2.dc.html`.

## What it shows

- **Search.** "Find a Slack channel" searches Slack on the server.
- **Refresh channels.** A button with the refresh icon reloads the list and keeps the selection.
- **Pill area.** It has a maximum height (`clamp(132px, 30dvh, 264px)`) and scrolls inside itself. Selected pills are shown first ("Selected · 5 of 10"), then all channels. Placeholder pills at the end show that the next 10 are loading.
- **Pill states.**
  - Joined: filled with ink.
  - Joining: dashed border with a spinner.
  - Needs invite: green-tinted, with a lock icon and the caption "Waiting for invite… checking". Step 3 keeps checking on its own and the pill turns Joined without a click once the bot is invited.
  - Failed: red-tinted, and the server message is the pill's description.
  - Not selected: plain.
- **Private-channel tip.** "type `/invite @Alex`, then press Refresh channels".
- **Join button.** "Join selected channels (N)", with a summary status beside it. N counts the selected pills that still need a join or a membership check. The button is disabled while a batch runs.
- **Channel settings card.** There is one row per selected channel, and each shows its approver and reply setting.
  - The open row (#team-support, the Say Hello channel) shows that channel's own approver, picked from its members, and "Who can it reply to?".
  - Each reply option has an info button with a tooltip. The "Selected people" tooltip is shown open.
  - Rows for channels that are not joined yet say "Join first".
  - A "Same for all channels" switch copies the open row's settings to every channel.
- **Back and Continue.** A note between them says how many selected channels will not be saved.
- **Step list.** Steps 1 and 2 are clickable. Step 4 unlocks once the assignment is saved.

## Notes

- This mockup shows the layout and states only. The real screen builds the pills from the shared `ChannelPill` component and the existing onboarding styles.
- At 1440x900 and 1920x1000 the page itself does not scroll. Only the pill area, the channel rows and the member list scroll.
- The phone layout keeps today's page scrolling and is not shown.
