# PEOPLE-ROLES-1 design: People lists real people and what each one does

`people.html` is a static mockup of two Console screens, each a full 1440x900 browser window with the existing Console sidebar. "Toggle theme" switches light and dark. `people-light.png` and `people-dark.png` are full-page screenshots of it (1440 wide, the two windows stacked).

It reuses the Console tokens and fonts from `apps/web/src/styles.css` (DM Sans, DM Mono and Schibsted Grotesk inside the Console shell), the `PageHeader`, `ConsoleSearch`, `SelectField`, `Panel` and `DataTable` layout of today's People page, and the Roster's look for employee names.

## What it shows

- **A · People.** Only real people are listed. AI employees (such as Donna and Harvey), the Local console sign-in and leftover rows from deleted employees are not there. The table has five columns:
  - **Person:** the name, with the kind of account under it (for example "Slack account").
  - **Role:** "Approver" with "for Donna and Harvey" under it, or "Member".
  - **AI employees:** one chip per employee the person works with. Each chip links to the employee's page.
  - **Channels:** the provider name (Slack, Telegram) and the channel name, or "Direct message".
  - **Last active:** when the person last wrote to an AI employee, as "12 minutes ago" with the date under it.
  The filters are Role (All roles, Approver, Member) and Channel provider. Search matches the person's name, an AI employee's name or a channel name. The panel line explains what an approver does.
- **A · Someone with no channel yet.** Jun Watanabe signed in to the Console but has not written to an AI employee. The row still shows, with "Member", "None yet", "No channels yet" and "Not yet".
- **B · Person page.** The header says the person's role and when they were last active. Three tiles sum up the role, the AI employees and the channels. "AI employees and channels" has one row per AI employee and channel, with the role in that channel and when the person last wrote there. "Accounts" lists the chat accounts linked to the person, with their verified state. The Gantry person ID stays at the bottom.

## Notes

- A person is an approver for an AI employee when they are an approver in a channel where that employee works. In every other channel they are a member.
- The approver role uses the Console's attention colours (green on a soft green background). Member uses the neutral chip.
- All text is 12px or larger.
- Names and channels are made up.
