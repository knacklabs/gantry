# Slack app installation

Gantry's Slack bot installation requests these bot scopes:

`chat:write`, `files:read`, `files:write`, `canvases:read`,
`canvases:write`, `app_mentions:read`, `channels:read`, `channels:history`,
`groups:read`, `groups:history`, `im:read`, `im:history`, `mpim:read`,
`mpim:history`, `channels:join`, `reactions:write`, and `users:read`.

`users:read` is optional. It lets Gantry show people's names and photos and
identify bots in channel member lists. It does not grant access to email
addresses. Existing installations can continue without it. Slack does not
provide names, photos, or bot status for other members until you add this
permission. Add `users:read` in Slack app settings and reinstall the app.

`reactions:write` is optional. It lets Gantry add and remove message reactions,
including the seen and running indicators. Gantry accepts a token without this
scope and warns about the missing reaction access. Messaging still works.
Add `reactions:write` in Slack app settings and reinstall the app to enable
reactions for an existing installation.

The canonical machine-readable list is `SLACK_APP_MANIFEST` in
`apps/core/src/cli/slack-install-scopes.ts`; both setup flows render that same
list. Existing workspace installations do not automatically receive newly
added scopes. Add the missing scopes in Slack app settings, reinstall the app
to the workspace, copy the new Bot User OAuth token, and run `gantry doctor`
again.

For installer-based channel onboarding, merge these exact entries into the
Slack app manifest. Keep the existing bot events and scopes alongside them:

```yaml
oauth_config:
  scopes:
    bot:
      - channels:read
      - groups:read
settings:
  event_subscriptions:
    bot_events:
      - member_joined_channel
```

`member_joined_channel` supplies `event.inviter` when Slack knows who invited
the bot. Gantry auto-registers the channel only when that inviter is already a
DM-established person. If `inviter` is absent or unrecognised, Gantry posts the
manual-setup message in the channel and seeds nobody. After changing the event
subscription or scopes, reinstall the app so Slack applies the manifest.

Canvas reads use Slack's canvas-as-file export: Gantry obtains `url_private`
through `files.info`, downloads it with the bot bearer token, and returns only
bounded text. The live export smoke remains deferred until the test workspace
is reinstalled with `files:read`; runtime `missing_scope` and export failures
remain explicit rather than silently returning partial content.

## Recover messages after a disconnect

Gantry records a starting time when the active Slack connection first sees a
registered route. It leaves earlier messages alone. After a reconnect or a
restart, Gantry checks for missed messages since the last complete scan.
Accounts that share a connection share the scan. Each account keeps its own
sender and trigger rules.

- A channel or direct message needs its own route for top-level messages.
- A thread needs its own route for replies, even when Slack also shows the reply
  in the channel. A thread route alone does not enroll the channel.
- Gantry uses the current text of a missed message. It does not replay edit,
  delete or command events.

The bot needs access to the conversation and its history. Public channels use
`channels:history`, private channels use `groups:history`, direct messages use
`im:history`, and group direct messages use `mpim:history`. Slack can restrict
[thread replies](https://docs.slack.dev/reference/methods/conversations.replies/)
for bot tokens, even when the bot can read
[channel history](https://docs.slack.dev/reference/methods/conversations.history/).
Gantry cannot recover messages that Slack no longer retains.

If a scan fails, Gantry keeps its previous checkpoint and retries. Slack rate
limits can delay recovery while live messages continue. If recovery still
fails, check channel membership and the installed scopes. Reinstall the app
after a scope change.
