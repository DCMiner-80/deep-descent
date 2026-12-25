# Deep Descent

Deep Descent is a browser-based 3D 6DOF mine shooter inspired by the classic Descent games. Fly a ship through underground mines, fight robots and rival pilots, and extract before the reactor melts down. It uses WebGL and supports real-time multiplayer over the internet.

**Play now:** https://deep-descent-x0e4wn.freebuff.site

**Gameplay trailer:** [Deep Descent — v1.3.0 Gameplay Trailer](https://deep-descent-x0e4wn.freebuff.site/#media) (29 seconds) shows the Leviathan Raid, ship ultimates, mine events, Core Heist, solo Anarchy and the World Eater, set to the original trailer score. Six gameplay screenshots are on the landing page.

The **Play now — no account** button starts an offline solo run at once. Sign-in is only needed for online rooms, friends and saved progress.

## Desktop app

Windows, Linux and macOS builds are on the [Releases page](https://github.com/DCMiner-80/deep-descent/releases/latest). The current release is **v1.3.0**.

| OS | File |
| --- | --- |
| Windows (x64) | `Deep-Descent-Setup-<version>.exe` |
| Linux (x64) | `Deep-Descent-<version>-linux-x86_64.AppImage` or `Deep-Descent-<version>-linux-amd64.deb` |
| macOS (Intel and Apple silicon) | `Deep-Descent-<version>-mac-x64.dmg`, `-mac-arm64.dmg` or `.zip` |

- The app loads the live site when the internet is available. Without a connection it opens a bundled offline copy of the game.
- Start the app with `--offline` or set `DD_OFFLINE=1` to always use the bundled copy.
- Offline progress and settings stay in the app profile folder, separate from the browser.
- The builds are not code-signed. On Windows, if SmartScreen warns, pick **More info**, then **Run anyway**. On macOS, right-click the app and pick **Open**.
- To build from source, run `cd desktop && npm ci && npm run dist:win` (or `dist:linux`, `dist:mac`). Pushing a `v*` tag runs `.github/workflows/release.yml` and creates a GitHub Release.

## Features

### Game modes

- **Mine Run (co-op, up to 8 pilots):** Break the reactor's shield relays, destroy the reactor and reach the exit pad before the 90 second meltdown ends. Downed pilots can be revived by an ally holding `R`, or they rebuild after 18 seconds. The host can add 0–4 wingman drones or fill empty pilot slots with wingmen (up to 4).
- **Leviathan Raid (co-op, up to 8 pilots):** Break the shield relays to wake the Leviathan, bring it down through three phases while it calls in escorts, then escape the meltdown. Works offline and online.
- **Anarchy (free-for-all):** Set a kill target, an optional round timer and up to 6 robots. The first pilot to the kill target wins, or the pilot with the most kills when time runs out.
- **Team Anarchy:** Cyan Squad fights Orange Squad with no friendly fire. Teams auto-balance, pilots can switch squads in the lobby, and team kills add to the squad score.
- **Survival:** A solo or co-op defense on any mine layout. Kill ten robot waves before they drain the reactor. Wave 10 is **Sudden Death**: a Core Warden Prime boss and its escorts. Pilots pick an upgrade card every third wave.
- **Expedition (offline solo):** Chain 3 mines (Descent) or 5 mines (Deep Descent) in one run. Each stage has a rotating objective and modifier, rising difficulty and a boss on the final mine. Shield damage and upgrades carry to the next stage.
- **Practice range:** A solo drill on Foundry Ring with no crew and no rankings.
- **Offline solo:** Play Mine Run, Leviathan Raid, Survival, Anarchy, Team Anarchy or Expedition against bots with no account. Offline sorties save XP, unlocks, challenges and runs in this browser.
- **Offline progress import:** When you sign in on a device with offline sorties, the home screen offers a one-time import of offline XP to your account.
- **Daily rival ghost:** Mine of the Day saves the day's best run path and plays it as a ghost ship on your next run.
- **Named bot pilots:** Offline Anarchy and Team Anarchy use six named pilots with Cadet, Pilot and Ace skill tiers. The home screen has an **Anarchy now** button for a one-click match against five bot pilots.

### Mines, objectives and rules

- **Mine of the Day:** Every UTC day gives all pilots the same seed, layout, difficulty, objective and modifier. The home screen shows today's rules, the time left, the top 5 pilots and your best run. Each pilot gets up to 30 daily runs a day.
- **Weekly community mine:** Every ISO week (UTC) gives all pilots the same co-op seed and rules. The home screen shows the week's rules, a countdown, the top 10 pilots and past winners. Limit: 30 runs per pilot per week.
- **Mine Night:** Every Saturday 19:00–21:00 UTC. Runs finished in this window earn double XP (cap 5000) and the **Mine Night** ship skin. The landing page shows a countdown banner.
- **Share-a-seed challenges:** Any signed-in pilot can create a challenge with a map, difficulty, objective, modifier, optional seed and optional title. Other pilots open it by a six-character code or a `?seed=CODE` link and see its rules, play count, top 10 and their best run.
- **Weekly Chaos:** One rotating Anarchy rule each ISO week (Railgun Duel, Low Gravity, Hazard Storm, Thin Shields) on a set map, playable offline against five bot pilots.
- **Wingman drones and crew scaling:** Reactor health and robot strength grow with crew size (human pilots plus wingmen). Anarchy and Team Anarchy do not scale.
- **Match modifiers:** Hazard surge (more hazards, 1.5x damage), Thin shields (shield cap 55), Faster meltdown (45 second escape window, Mine Run only) and Standard rules.
- **Objectives (Mine Run):** **Core Run** (break the relays, destroy the reactor, extract), **Black Box** (recover the data core first), **Hold the Drill** (guard the drill while it cores the reactor) and **Core Heist** (break the relays, pull the core loose, carry it to the landing bay; the carrier flies slower and the reactor cannot be destroyed instead).
- **Hazards and boss:** Plasma vents, cryo fields and shock arcs damage ships in rooms. **Core Warden Prime** is an optional three-phase boss that guards the reactor.
- **Mine events and props:** In PvE matches the host starts timed mine events: blackout, cave-in, gravity surge and lava surge. Fuel tanks explode when shot and supply crates pay score.

| Layout | Rooms | Notes |
| --- | --- | --- |
| Abyss Mine | 17 | Full mine with tunnels, halls, a vertical shaft and a reactor core. |
| Foundry Ring | 5 | Compact ring with a central hub, vault, loading dock and gantry. |
| Crossfire | 5 | Compact four-arm cross with a reactor chapel and side galleries. |
| Glass Trench | 6 | Six-room loop with a hall, vault, workshop, gallery and reactor room. |
| Cinder Spire | 8 | Eight-room loop with a slag vault, a workshop wing and a bright forge core. |

Every layout works with every mode. Each match builds its mine from a shared seed, so all pilots see the same world.

### Ships, combat and progression

- **Ship classes:** Scout (fast, light shield), Vanguard (balanced) and Juggernaut (heavy shield, slower).
- **Ship ultimates:** Damage dealt charges a meter. When it is full, press `B` to fire your class ultimate: Scout **Phase Dash** (blink forward and ignore damage briefly), Vanguard **Aegis Dome** (a dome absorbs damage for you and nearby allies) or Juggernaut **Quake Slam** (a shockwave blasts robots and ships around you).
- **Loadouts:** Skirmisher, Breacher and Lancer. Each limits which primary and secondary weapons you can carry.
- **Primary weapons:** Pulse Laser, Spreadfire, Plasma Cannon and Railgun.
- **Secondary weapons:** Concussion, Seeker, Proximity Mine and Swarm Pod.
- **Weapon levels:** Each weapon gains levels 1–5 during a run from the damage it deals. Each level adds +15% damage and +4% fire rate.
- **Weapon evolutions:** A weapon that reaches level 5 evolves for the rest of the run with new stats, a new color and a new name (for example Railgun becomes Nova Lance and Pulse Laser becomes Twin Storm).
- **Upgrade cards:** After each relay in Mine Run, every third Survival wave and every fourth PvP kill, pick one of three cards. Press `1`, `2` or `3`, or click a card. Upgrades last for the run.
- **Pickups and power-ups:** Shield, Energy and Ammo pickups; Overdrive, Afterburner and Repair Kit power-ups. An optional Intel Core in a side room awards 500 score.
- **Robots:** Spider Drone, Wasp Interceptor, Driller, Sentry Turret, War Monger and Core Warden, plus Stinger, Bulwark and Seeder. Difficulty (Cadet, Pilot, Ace) scales health, damage and reactor strength.
- **Flares and warnings:** Flares decoy homing missiles. Red arcs and a beep warn about damage and missile locks.
- **XP and levels:** Missions, kills, escapes, wins, score and time earn XP. Online XP is saved to your account; offline XP stays on the device.
- **Cosmetics and challenges:** Hull skins, engine trails, name badges and decals unlock as your level rises. Three daily and three weekly UTC challenges appear on the home screen. Change ship class, loadout and cosmetics in **Pilot bay**.

### Crew, friends and communication

- **Find a game:** The home screen checks for an open room first. If none is open, you wait in a short queue. A second waiting pilot starts a shared public room with you. If no one joins within 25 seconds, the Worker opens a room with you and three wingmen. The **Open Mines** panel lists open rooms and the online count.
- **Fill empty slots with bots:** The host can fill empty pilot slots in every mode (wingmen in Mine Run, hostile robots in PvP).
- **Reconnect:** If the realtime link drops, the game retries, rejoins the room and resyncs crew state from the host.
- **Drop in and spectate:** The Open Mines list marks running co-op and raid rooms with a free slot. Press **Drop in** to join the match in progress. Press **Watch live** on a lobby or running room to watch in 3D as a spectator without taking a crew slot.
- **Lobby tools:** Four-character room codes, invite links, private rooms, host settings (mode, layout, difficulty, max pilots, kill target, round timer, bots, modifier, relays, objective, boss, hazards), ready flags, auto-start, auto-rematch, team switch, host kick, host handover and lobby chat.
- **Parties:** Up to 4 pilots can form a party with a six-character code. The leader can press **Find game with party** to open a public co-op room and pull the whole party into it.
- **Friends:** Each pilot has a six-character friend code. See who is online, join a friend's room, remove a friend or add pilots from recent runs. Invites appear on the friend's home screen.
- **Callsigns:** Callsigns are unique inside a room. A duplicate callsign gets a number (`Bob 2`, `Bob 3`).
- **Chat and radio:** Crew chat on `Enter`. In Team Anarchy, chat goes to your squad by default; use `/all` for everyone. Quick radio on `Z` (Attack), `G` (Defend), `H` (Help) and `J` (Nice). Location pings on `V`. Downed pilots call for help.
- **Block list:** Block a pilot from the crew list, friends list or recent pilots. Blocks apply on every device. A blocked pilot cannot join your room, is hidden from your open mines, is never matched with you in the queue, and their chat is hidden from you. Manage blocks in the social panel.
- **Mute, report and vote kick:** Mute a pilot on your screen, send a report or vote to remove a disruptive pilot in the lobby. The host cannot be vote-kicked.

### Voice chat

- Opt-in full-duplex voice chat works in online room lobbies and during online matches, with up to 8 pilots.
- Audio travels directly between browsers over WebRTC. The room socket carries only connection setup messages. The server does not store or relay voice audio.
- Click **Join voice** in the lobby top bar or in the game HUD. **Leave voice** stops the microphone. Press `N` to mute or unmute your mic. Mute and deafen buttons sit next to Join voice.
- The voice panel lists everyone in the channel and highlights who is speaking. Pilots you mute or block locally are skipped when they try to join, and dropped if you mute or block them while connected.
- Voice chat needs HTTPS (or localhost) and a browser with WebRTC and microphone support (for example a current Chrome, Edge, Firefox or Safari). Offline sorties, the offline desktop shell and the portal build show no voice controls.
- The client uses public STUN servers by default. For strict networks, set optional Worker variables or secrets: `VOICE_TURN_URL` (up to 3 `turn:` or `turns:` URLs, separated by commas or spaces), `VOICE_TURN_USERNAME` and `VOICE_TURN_CREDENTIAL`. The client reads them from `GET /api/voice/ice`, which needs sign-in. Every signed-in member can read this config, so keep the TURN username and credential secret and prefer short-lived credentials.

### Records, results and replays

- **Records:** Sector records on the home screen show top pilots, fastest escapes and recent runs, with map, mode and season filters. Seasons are UTC calendar months; past winners stay on the records panel.
- **Community raid:** Every UTC week all pilots share one boss, the **World Eater**. Each finished online run with a verified replay deals damage to its shared health pool, and pilots who deal at least 2,500 damage in the week earn the **World Eater** badge. The home screen shows its health and top contributors.
- **Pilot record and awards:** Your career page shows level, XP, totals, per-map bests and your last 20 runs. Awards: Top Gun (kills), Escape Artist (escapes), High Score (best score) and Veteran (missions).
- **Result card and share links:** Save your after-action report as a PNG. **Share result** creates a short link (`/s/CODE`) to a public result page. Shared links work without sign-in.
- **Beat-my-run links:** Shared pages link back into the same mine: `?seed=CODE`, `?daily=1`, `?weekly=1` or `?play=1` with the run's mode, map, difficulty, modifier, objective and seed.
- **Replays:** Online matches record pilot paths and events. The results screen has a **Watch replay** button with play/pause, seek, 0.5x–4x speed and an event list. Replays are visible to room members only.
- **Save clip:** Press `K` in a match, or use **Save clip** on the results screen, to download the last 15 seconds of gameplay as a WebM file. The game HUD is not in the clip.
- **Server checks:** The Worker checks each online result against the match clock, the kill target and plausible stat limits. Invalid results earn no XP. Results without a valid stored replay are capped at 300 XP per pilot.

### Safety and moderation

- **Reports:** A report saves the target user ID (looked up from the room roster), room code and match number. Signed-in pilots can follow their last 10 reports in **My reports**.
- **Admin page:** Pilots whose user IDs are in `ADMIN_SUBS` can open `/admin/reports` to review reports, add notes, suspend accounts for 1 hour to 30 days, lift suspensions and see play counts and a funnel table.
- **Chat filter and rate limits:** Common profanity is masked. Room actions, queue joins, friend requests, invites, reports, uploads, share links and other writes have rate limits.

### Accessibility, options and audio

- **Flight school and guided first run:** A short tutorial on the practice range teaches flight, weapons, the map and the pause menu. **Play now** starts a guided offline Mine Run for new pilots.
- **Options:** Text size, screen shake, gamepad status, languages (English, Spanish, Portuguese), key rebinding, five colour palettes, HUD scale, visual alert cues, render scale, glow/bloom, effects quality, auto performance and one-click Performance and Quality modes.
- **Touch controls:** On-screen sticks and buttons for phones and tablets, with Auto, Always on and Off modes.
- **Audio:** All sound is made at runtime with Web Audio; the game ships with no audio files. World sounds are 3D positioned, and an original retro synth soundtrack plays through the menu, lobby and matches. Volume, music volume and mute are in the pause menu.
- **Browser notifications:** Turn on **Browser notifications** in the pause menu to get Web Push messages for friend requests, room invites, party rooms and report status changes. A **Send test notification** button checks the setup.
- **Public watch page:** `/watch` shows public live rooms with a scoreboard and a top-down map. No sign-in is needed.
- **Portal build:** `?portal=1` (or `?guest=1`) hides sign-in, Discord, GitHub, install and watch buttons and keeps offline solo play. `npm run pack:portal` writes a portal zip and an itch.io page draft to `dist/portal/`.

## Controls

| Input | Action |
| --- | --- |
| `W` / `A` / `S` / `D` | Thrust forward/back and strafe left/right |
| `Space` / `C` | Ascend / descend |
| `Q` / `E` | Roll left / right |
| Arrow keys | Yaw and pitch |
| Mouse | Pitch and yaw (click the view to lock the mouse) |
| `Shift` | Afterburner |
| Left mouse / Right mouse | Fire primary / secondary |
| `1` `2` `3` `4` / `X` | Select primary / cycle secondary weapons |
| `F` | Deploy a flare |
| `B` | Fire your ship's ultimate when the meter is full |
| `Tab` or `M` | Tactical map |
| `R` (hold near a downed ally) | Revive in Mine Run |
| `V` | Ping the location ahead of you |
| `Z` / `G` / `H` / `J` | Quick radio: attack, defend, help, nice |
| `Enter` | Open crew chat |
| `N` | Mute or unmute your voice mic (online rooms) |
| `K` | Save a clip of the last 15 seconds (online matches) |
| `Esc` | Release the mouse / pause menu and settings |

The pause menu has mouse sensitivity, field of view (60–110), master volume, music volume, invert Y, flight assist, mute, HUD scale, colour palette, render scale, effects quality, touch controls, visual alert cues, glow/bloom, auto performance, Performance/Quality presets, text size, screen shake, browser notifications, language, gamepad status and key rebinding.

A connected gamepad works too: left stick aims, right stick thrusts, bumpers roll, triggers fire, `A` boosts, `B` fires a flare, and `X` / `Y` cycle weapons. On phones and tablets, touch controls add a FLY stick, an AIM pad and buttons for fire, missile, boost, flare, next weapon, map, up/down, roll and pause.

## Development

You need Node.js and npm. Wrangler and esbuild install with the project.

```bash
git clone https://github.com/DCMiner-80/deep-descent.git
cd deep-descent
npm install
npm run dev
```

`npm run dev` builds the bundle and starts the app Worker on `http://localhost:8787` and the Freebuff Realtime helper on port `8788`. Open `http://localhost:8787`. For a two-player test, open two tabs with `?dev=alice` and `?dev=bob`. This guest login is for local development only. Local data stays in `.wrangler/state`.

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Build, then start the local app Worker and realtime helper. |
| `npm run build` | Bundle the browser app, CSS, fonts and Worker into `dist/`. |
| `npm run check` | Check syntax, HUD element IDs and game method calls, then build. |
| `npm test` | Run the Node test suite (rules, Worker routes, crypto, client wiring, maps, tutorial and more). |
| `npm run smoke` | Check the live site (or `--url <origin>`). Use `--local` to start local Workers and run a two-client room flow. |
| `npm run pack:portal` | Build the portal zip and itch.io page draft in `dist/portal/`. |
| `node desktop/prepare-offline.mjs` | Copy the built game into `desktop/web/` for the offline desktop copy. |
| `npm run discord:digest` | Post the daily and weekly digest to the Discord webhook. |

`dist/` is generated and is not committed. GitHub Actions runs `npm run check`, `npm test` and the local smoke test on every push and pull request, and runs the live smoke check every 15 minutes.

## Project layout

```text
public/index.html            App shell, screens, HUD markup and manual
public/sw.js                 Service worker: offline cache, push and click handling
public/manifest.webmanifest  App manifest
public/assets/media/         Landing page trailer and screenshots
src/client/                  Browser code: main.js (app UI and wiring), voice.js, clip.js, replay.js, resultcard.js,
                             push.js, tutorial.js, touch.js, i18n.js, styles.css
src/shared/                  Shared rules: config.js (modes, weapons, robots), features.js
src/game/                    Gameplay: game.js, host.js, level.js, models.js, hud.js, effects.js, audio.js, carry.js, net.js
src/worker.js                Worker API: auth, rooms, results, realtime tickets, D1 schema
freebuff-realtime/           Freebuff Realtime helper (see its README)
cloudflare-redirect/         Worker for the short link https://deep-descent.dcminer80.dpdns.org
scripts/                     build, check, dev, smoke, icons, portal-pack, discord-digest
tests/                       Node test suite (node --test)
desktop/                     Electron desktop app and offline fallback
docs/                        launch-kit.md, portal-submission.md, community-bot.md
.github/workflows/           CI, release, uptime and scheduled reminder workflows
freebuff-site.json           Freebuff Sites deploy manifest
wrangler.jsonc               Local Wrangler configuration
```

## Architecture

- **Client:** Three.js renders the 3D scene. Gameplay, flight, weapons and effects run in `src/game/`. esbuild bundles `src/client/main.js` into `dist/public/app.js`.
- **Match host:** The lowest-numbered online pilot is the match host. In Mine Run the host simulation owns robots, relays, reactor health and the meltdown timer, and shares snapshots over the realtime channel. If the host leaves, host command moves to the next online pilot.
- **Realtime and offline:** Freebuff Realtime carries room presence, sync batches, shots, pings, chat and voice setup. The service worker precaches the app shell and static files for offline play; `/api/*`, `/auth/*` and `/admin/*` are never cached.
- **Worker (`src/worker.js`):** Serves static assets and `/api/*` routes: session, profile and loadout, offline import, rooms, leaderboard, challenges, Mine of the Day, weekly mine, seeds, queue, parties, blocks, social, reports, replays, shares, push, metrics, health and realtime tickets. Writes need a same-origin request, and data is scoped to the signed-in `user.sub`.
- **Database:** Cloudflare D1 (`DB`) stores pilots, rooms, runs, social data and feature tables. Schema and additive migrations run on the first API request that needs them. Old rooms are cleaned up; finished runs stay for leaderboard history.
- **Auth:** Freebuff OIDC through `@freebuff/auth`. Local development uses guest identity only.

## Deployment

The game is deployed on **Freebuff Sites** at https://deep-descent-x0e4wn.freebuff.site.

- Build output: `dist/worker.js` and `dist/public/`, described by `freebuff-site.json` with `realtime: true`. Run `npm run build` before deploying.
- Freebuff Sites injects the `DB`, `REALTIME` and `ASSETS` bindings and the auth settings.
- Optional settings:
  - `ADMIN_SUBS`: comma-separated Freebuff user IDs that may open `/admin/reports`.
  - `VOICE_TURN_URL`, `VOICE_TURN_USERNAME`, `VOICE_TURN_CREDENTIAL`: add a TURN relay for voice chat on strict networks. Without them, voice chat uses public STUN only.
  - `COMMUNITY_DISCORD_URL` in `src/client/main.js`: shows the Discord button in the hero after a rebuild.
  - `CRON_SECRET` (Worker secret) and GitHub secrets `CRON_SECRET` and `DISCORD_WEBHOOK_URL`: enable the scheduled Mine Night reminder and community digest workflows. See `docs/community-bot.md`.
- After each deploy, run `npm run smoke`. A 502 "Site unavailable" answer means the origin needs a redeploy.
- For another Workers host, bind D1 as `DB`, Freebuff Realtime as `REALTIME`, static assets as `ASSETS`, and set `APP_ORIGIN` plus the Freebuff auth values.
- The short link https://deep-descent.dcminer80.dpdns.org is a separate Worker in `cloudflare-redirect/` (see its README).

## Built with

- [Three.js](https://threejs.org/)
- [esbuild](https://esbuild.github.io/)
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/)
- [Freebuff Sites](https://freebuff.com/) (hosting, D1, auth and realtime)
- Orbitron and Rajdhani fonts via Fontsource

Deep Descent is a fan-style project inspired by the classic Descent series. It is not affiliated with the original rights holders.
