# SLACK-CREATE-GUIDE-1 design: Slack steps in Create AI employee

`create-slack-step.html` is a static mockup of the Channel account step of the Create AI employee dialog, with Slack chosen. It shows three moments, each a full 1440x900 browser window with the Roster dimmed behind the dialog. "Toggle theme" switches light and dark. `create-slack-step-light.png` and `create-slack-step-dark.png` are full-page screenshots of it (1440 wide, the three windows stacked).

It reuses the Console tokens and fonts from `apps/web/src/styles.css`, the dialog layout from `agent-create-route.tsx`, and the look of onboarding step 2 (the two numbered steps, the token boxes, the side drawer).

## What it shows

- **A · Before the link is clicked.** Slack is already chosen in the Provider box (the employee has no channel account yet). Step 1, "Create the app", is open. It says the Slack bot will be named after the employee ("Mara Support"). The "Create Gantry Slack App" button opens Slack in a new tab with the employee's settings filled in. "See what it sets up" opens the permissions drawer. Step 2, "Connect it", waits below. "Save account" is off.
- **B · Pasting the wrong token.** After the button is clicked, step 1 shows a check and step 2 opens. It has the two token boxes, each with where to find it: "App-level token" and "Bot user OAuth token". A bot token (xoxb-) was pasted in the app token box. The box turns red and a short message sits under it: "App-level token must start with xapp-." The "Where to find the tokens" link sits under the boxes. "Save account" stays off until both tokens look right.
- **C · "Where to find the tokens" drawer.** The right-hand drawer opens over the dialog. It is the same drawer onboarding uses: one picture of the Slack page per token, with the field highlighted. Closing it (Escape or the close button) returns to the dialog on the same step with what was typed.

## Notes

- There is no account label or display name box. The account is saved under the employee's name. The sub-heading "Add a channel account for Mara Support" says so.
- The error message uses the same wording as onboarding ("<token name> must start with <prefix>."), so each box names its own token. It is not a separate "this looks like a bot token" message.
- Telegram, Discord and Teams keep their current token boxes and are not drawn here.
- Colors are the Console tokens in both themes. The error text is the danger color mixed with the text color, as in onboarding, so it stays readable on both backgrounds.
- All text is 12px or larger. The small text inside the pictures of the Slack page in drawer C is 12px here. The shipped drawer is not changed by this story.
- The buttons and links are real buttons and links, so keyboard use works as in onboarding. "Save account" is disabled, not hidden.
