# SLACK-PEOPLE-1 design: clear names in the approver picker

`approver-picker.html` is a static mockup of the right panel of step 3 (Assign Work) at 1440x900. Open it in a browser. The "Toggle theme" button switches between light and dark. `approver-picker-light.png` and `approver-picker-dark.png` are screenshots of it at 1440x900. It uses the colours, type and shapes of `docs/design/ONBOARD-3/assign-work.html`.

## What it shows

- **A · Names shown, approver picker open.**
  - The picker button shows the chosen approver: photo or initials, real name, and the Slack @name underneath.
  - The open list has a search box ("Search by name or @name"). It finds people by real name or @name.
  - Each option shows a photo when Slack has one, otherwise initials on a soft tint. The real name comes first and the @name second. When the @name is the same as the real name, or there is none, only the name shows.
  - The chosen person has a check mark. The keyboard-focused option has a focus ring.
  - The list footer says how many people are loaded and that bots and apps are not listed. "Show more" loads the next page.
  - "Selected people" under "Who can it reply to?" uses the same small photo or initials, name and @name. The approver keeps the "Approver" tag.
  - Each channel row's summary shows the approver's small photo or initials and real name, for example "Priya Raman · 2 people", including rows that have not been opened yet.
- **B · Slack has not shared names yet.**
  - This shows a Slack app installed before this change, without the Users permission (`users:read`).
  - A green note above the picker explains, in three plain steps, how to add the Users permission and reinstall the app. It has "Open Slack app settings" (opens Slack's app page in a new tab) and "Check again" (loads the people again).
  - Without the permission, people show as "Slack member" with their member code and a plain person icon.
  - The employee's own bot is still hidden. Other bots can only be hidden once Slack shares names, and the footer says so.

## Notes

- This mockup shows the layout and states only. The real screen builds the photo or initials, the name with @name, and the searchable picker from shared components (`PersonAvatar`, `PersonLabel`, `PersonPicker`) and the existing onboarding styles.
- In the real screen the open list floats over the content below it. The mockup lays it out in the page so the reply list stays visible.
- Photos in the mockup are drawn placeholders. The real screen loads the photo from Slack and falls back to initials when it fails.
- All text is 12px or larger.
