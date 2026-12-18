# SLACK-LIVE-1 design: instant receipt and "is thinking…" in Slack

`live-receipt.html` is a static mockup of one Slack thread in four moments, at 1440x900. "Toggle theme" switches light and dark. `live-receipt-light.png` and `live-receipt-dark.png` are screenshots of it. It shows a neutral chat layout, not Slack's own look; the real signals are Slack's native reaction and thread status line.

## What it shows

- **A · Message arrives.** 👀 is added within about half a second, without waiting for the sender name lookup, file download or turn start.
- **B · Employee is working.** The thread shows "Donna is thinking…" until the reply. Progress text from the employee replaces it while shown. The 👀 → ⏳ swap is gone; 👀 stays.
- **C · Reply lands.** The status line clears when the reply posts. 👀 stays as "seen".
- **D · Permission not granted yet.** Slack refuses the status quietly; nothing errors in Slack, 👀 still shows and the reply arrives as normal.

## Notes

- All text is 12px or larger.
