# Deep Descent — Discord posts and Mine Night reminders

This guide sets up the automated Discord posts and the browser push reminder for Mine Night. The code is in the repository. The steps below need the owner's Discord and GitHub accounts.

## What posts, and when (all UTC)

| Workflow | Cron | What it does |
| --- | --- | --- |
| `community-digest.yml` | `15 0 * * *` (every day 00:15) | Posts **Mine of the Day**: map, rules, seed, top 3 pilots and the play link. |
| `community-digest.yml` | `20 0 * * 1` (Monday 00:20) | Posts the **Weekly Community Mine**: week label, rules, seed, top 3 pilots and the play link. |
| `community-digest.yml` | `30 18 * * 6` (Saturday 18:30) | Posts the **Mine Night reminder**: next window, double XP, the Mine Night ship skin and the play link. |
| `mine-night-reminder.yml` | `*/10 18 * * 6` (Saturday 18:00–18:50) | Calls `POST /api/cron/mine-night` on the Worker. In the 1–35 minute window before 19:00 UTC it sends one browser push per subscribed pilot and returns `{ ok: true, skipped: 'not_window' }` at other times. A pilot is marked as reminded for the week only when at least one push was sent, so a failed push is retried on the next run. GitHub can start scheduled jobs late; the repeated runs cover that. |

The community digest script reads public data from `GET /api/community/digest`. It holds no secrets. The push reminder route needs `CRON_SECRET` on the Worker.

## Setup steps

1. **Discord server and invite.** Create the server, make a permanent invite, then set `COMMUNITY_DISCORD_URL` in `src/client/main.js` (near the top, line 55) to that invite URL. Rebuild and deploy. The hero button stays hidden while the value is empty.
2. **Discord webhook.** In the channel for the announcements, open *Edit Channel → Integrations → Webhooks → New Webhook*. Copy the webhook URL. Add it as a GitHub repository secret named `DISCORD_WEBHOOK_URL` (*Settings → Secrets and variables → Actions*).
3. **Worker secret for push reminders.** Generate a random string (for example `openssl rand -hex 24`). Add the same value in two places:
   - GitHub repository secret `CRON_SECRET`.
   - Worker environment secret `CRON_SECRET` (for example `npx wrangler secret put CRON_SECRET`, or the site environment settings on Freebuff Sites). Without it, `/api/cron/mine-night` answers `503 cron_disabled` and no push is sent.
   - Push reminders only reach pilots who enabled **Browser notifications** in the pause menu. The Worker sends them with the existing Web Push code and needs its VAPID keys, which are generated on first use.
4. **Optional site URL.** Add a repository variable `DD_SITE_URL` when you test on a preview site. If it is empty, both workflows use `https://deep-descent-x0e4wn.freebuff.site`.
5. **Enable Actions.** Scheduled workflows run only when GitHub Actions is enabled for the repository.
6. **Test without posting.**
   - `node scripts/discord-digest.mjs --kind=daily --dry-run`
   - `node scripts/discord-digest.mjs --kind=weekly --dry-run`
   - `node scripts/discord-digest.mjs --kind=minenight --dry-run`
   - In GitHub: run the *Discord community digest* workflow by hand and pick a kind.
   - In GitHub: run *Mine Night reminder* by hand. Outside the 1–35 minute window it returns `skipped: not_window`; that is expected.

## Scripts and endpoints

- `scripts/discord-digest.mjs` (`npm run discord:digest -- --kind=daily --dry-run`): fetches the digest and posts it. Flags: `--kind=daily|weekly|minenight|auto`, `--site=URL`, `--dry-run`. `auto` picks Mine Night on Saturday 18:00–18:59 UTC, the weekly mine on Monday, and the daily mine at other times.
- `GET /api/community/digest` (public): daily and weekly rules, top 5 pilots, Mine Night window and the current Chaos rule. No account data.
- `POST /api/cron/mine-night` (header `Authorization: Bearer <CRON_SECRET>`): sends the Mine Night push once per subscriber per ISO week, only inside the 1–35 minute window before the 19:00 UTC start (usually about 30 minutes before). A pilot gets one reminder per week; a pilot with no push sent is not marked and can be retried on the next scheduled run.

## Still needs the owner

- Creating the Discord server and permanent invite.
- Creating the channel webhook and the GitHub/Worker `CRON_SECRET` values.
- Turning on GitHub Actions for the repository.
- Posting the manual community messages in `docs/launch-kit.md`.
