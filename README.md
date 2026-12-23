# Deep Descent

Deep Descent is a browser-based 3D 6DOF mine shooter inspired by classic Descent games. Fly a ship through underground mines, fight robots and rival pilots, and extract before the reactor melts down. It runs in the browser with WebGL and supports real-time multiplayer over the internet.

**Play now:** https://deep-descent-x0e4wn.freebuff.site

## Features

### Game modes

- **Mine Run (Co-op, up to 8 pilots):** Shield relays cut reactor damage to 35% until both relays are destroyed, then the reactor core can be finished off. When the reactor falls, the 90 second meltdown starts and every living pilot must reach the unlocked exit pad to extract. The host can also turn the relay shields off. Downed pilots can be revived by an ally holding `R` within 17 m, or they rebuild automatically after 18 seconds.
- **Anarchy (free-for-all):** Set a kill target, an optional round timer, and up to 6 robots. The first pilot to the kill target wins, or the pilot with the most kills when time runs out.
- **Team Anarchy:** Cyan Squad fights Orange Squad with no friendly fire. Teams auto-balance on join, pilots can switch squads in the lobby, team kills add to the squad score, and ships, nameplates and HUD use squad colors.
- **Practice range:** A solo drill on Foundry Ring. No crew, no rankings.
- **Offline solo (no account needed):** Play Mine Run, Anarchy or Team Anarchy against bots from the landing screen or the home screen. Offline sorties save XP, unlocks, local challenges and recent runs in this browser only. After the first visit the game also starts with no connection, and a supported browser can install it as an app.
- **Offline progress import:** When you sign in on a device that has offline sorties, the home screen offers a one-time import of offline XP to your account. The server recomputes the XP from the saved runs; local records stay on the device.

### Mine of the Day, wingmen, crew scaling and modifiers

- **Mine of the Day:** Every UTC day gives all pilots the same mine seed, layout, difficulty, objective and modifier. The home screen shows today's rules, the time left, the top 5 pilots, your best run and past winners. Each run starts from the daily panel and logs like a normal run, so it counts for XP, challenges, seasons and records. A start token is single use, the server checks the run against the match clock, and pilots get up to 30 daily runs a day.
- **Wingman drones (Mine Run):** The host can add 0 to 4 allied wingman drones to an online crew, or fill empty pilot slots with wingmen (up to 4). Wingmen launch with the crew, escort pilots, shoot hostile robots and cannot be damaged. They never count for score or records. Offline solo Mine Run has the same wingman picker.
- **Crew-size scaling (Mine Run):** Reactor health and robot strength grow with the crew size (human pilots plus wingmen). Reactor health is x1, x1.35, x1.7 ... up to x3.45 at crew 8; robot hull is x1 to x1.7 and robot damage is x1 to x1.42. Anarchy and Team Anarchy do not scale.
- **Match modifiers:** Each room or offline sortie can pick one modifier. **Hazard surge** adds twice as many hazards and they hit 1.5x as hard. **Thin shields** caps every pilot shield at 55 instead of 100. **Faster meltdown** (Mine Run only) cuts the escape window from 90 to 45 seconds. **Standard rules** is the default. Offline solo and online rooms share the same options.
- **Cinder Spire:** A fifth mine layout with eight rooms in a loop, a slag vault, a workshop wing and a bright forge core.

### Objectives, hazards and boss (Mine Run)

- **Core Run:** Destroy both shield relays, break the reactor, then extract.
- **Black Box:** Recover the black box data core before the reactor can be damaged.
- **Hold the Drill:** Guard the mining drill while it cores the reactor.
- **Mine hazards:** Plasma vents, cryo fields and shock arcs appear in rooms. They damage ships that linger in them.
- **Core Warden Prime:** An optional three-phase boss guards the reactor. It changes speed, fire rate and spread as its health drops.
- The host picks the objective, boss and hazard switches in room settings. Offline solo has the same switches.

### Ships, loadouts and progression

- **Ship classes:** Scout (fast, light shield), Vanguard (balanced) and Juggernaut (heavy shield, slower).
- **Loadouts:** Skirmisher, Breacher and Lancer. Each one limits which primaries and secondaries you can carry, and weapon slots that are not in your loadout show as locked.
- **XP and levels:** Missions, kills, escapes, wins, score and mission time earn XP. Online XP is stored in your account. Offline XP is stored on the device.
- **Cosmetics:** Hull skins, engine trails, name badges and decals unlock as your level rises. Change ship class, loadout and cosmetics in **Pilot bay** on the home screen.
- **Challenges:** Three daily and three weekly UTC challenges appear on the home screen. Offline solo shows the same daily and weekly list, tracked from local runs.

### Friends, invites and safety

- **Friend code:** Each pilot gets a six-character code. Copy it, or enter a friend's code to send a friend request.
- **Friends list:** See who is online, join a friend's room, remove a friend, or add pilots from recent runs.
- **Party invites:** Invite a friend to your room from the lobby. The invite appears on their home screen, where they can join or dismiss it.
- **Mute, report and vote kick:** Mute a pilot on your screen, send a report, or vote to remove a disruptive pilot in the lobby. The room host cannot be vote-kicked.
- **Account block list:** Block a pilot from the crew list, your friends list or recent pilots. Blocks are saved on your account, so they apply on every device. A blocked pilot cannot join your room, is hidden from your open mines, is never matched with you in the queue, and their chat is hidden from you. Blocking also removes a friendship and pending invites between the two pilots. Manage blocks in the social panel; the list holds up to 100 pilots.
- **Reports that link the player:** A report looks up the reported callsign in the room roster and saves the target user ID, room code and match number. If the callsign is not in the room, the report is still saved.
- **Suspends:** On `/admin/reports` an admin can suspend a linked account for 1 hour, 1 day, 7 days or 30 days, or lift a suspension. Suspended pilots get a "suspended" message with the end time when they try to create or join a room, start or join the queue, open a realtime link, start a daily run or use room actions. They are removed from rooms and the queue when suspended. Every suspension and lift is saved in an audit log, and the admin page lists suspended accounts.
- **Chat filter:** Chat text is cleaned and common profanity is masked.
- **Rate limits:** Room creation, room joins, queue joins, friend requests, crew invites and reports have per-pilot limits. Over the limit, the request is refused and the pilot sees a "wait a moment" message.
- **Report review:** Reports stay in the database. Pilots whose user IDs are listed in the `ADMIN_SUBS` environment variable can open `/admin/reports` to read reports, set each one to new, reviewed, dismissed or actioned, suspend accounts and see the play counts table.

### Accessibility, graphics and touch

- **Flight school:** A short interactive tutorial on the practice range teaches mouse capture, thrust, weapons, the map and the pause menu. New pilots see a prompt on the home screen. After the basics, an advanced track teaches the afterburner, flares, pings and radio, then a short briefing on relays, Core Warden Prime, hazards and revives. Every advanced lesson has a Next lesson button for touch and gamepad players.
- **Keybinds:** Remap the main flight, weapon, map and radio keys in the pause menu. Arrow keys and digits 1-3 keep their standard behaviour, and mouse buttons and gamepads stay standard.
- **Colour palettes:** Default, deuteranopia, protanopia, tritanopia and high-contrast palettes.
- **HUD scale:** Scale the HUD corner panels from 80% to 130%.
- **Visual alert cues:** Toggle the alarm frame, screen vignettes and radio banner.
- **Graphics options:** Render scale, glow/bloom toggle, effects quality and one-click Performance and Quality modes. Auto performance is on by default: when the frame rate drops during a match, it lowers the display quality for that match without changing your saved settings.
- **Touch controls:** On-screen sticks and buttons for phones and tablets, with Auto, Always on and Off modes. The HUD adapts to small screens.

### Result cards and validation

- **Result card:** Save your after-action report as a PNG image from the results screen.
- **Server validation:** The Worker checks each online result against the match clock, the kill target and sane stat limits. In Anarchy and Team Anarchy, total kills cannot be higher than total deaths in the same match. Invalid results are rejected and earn no XP.
- **Per-pilot result confirmation:** The pilot who finishes the run is awarded right away. Other signed-in crew members confirm their own result from the results screen; the server then awards them the lower of the reported and confirmed score, kills and deaths, and the escape counts only if both agree. If a pilot never confirms, the reported row is awarded after a 30 second grace period so XP is not lost when a tab closes.
- **Match referee:** The Worker keeps the match clock and saved state snapshots for online rooms, checks who owns the host role, and awards XP and unlocks when a run is logged.
- **Daily/weekly challenges and records:** Home screen records can be filtered by map, mode and season, and include per-map records.

### Audio

- All sound is synthesized at runtime with Web Audio. The game ships with no audio files.
- An original retro synth soundtrack loops through the menu, lobby and matches, with bass, arpeggio, lead, pads and drums.
- Master volume and mute control all sound. A separate Music volume slider in the pause menu controls only the soundtrack. Set it to 0 to turn the music off.
- Music starts after the first click or tap, as browser autoplay rules require.

### Mine layouts

| Layout | Rooms | Notes |
| --- | --- | --- |
| Abyss Mine | 17 | Full expedition mine with tunnels, halls, a vertical shaft and a reactor core. |
| Foundry Ring | 5 | Compact ring with a central hub, vault, loading dock and gantry. |
| Crossfire | 5 | Compact four-arm cross with a reactor chapel and side galleries. |
| Glass Trench | 6 | Compact six-room loop with a hall, vault, workshop, gallery and sealed reactor room. |
| Cinder Spire | 8 | Eight-room loop with a slag vault, a workshop wing and a bright forge core. |

Every layout works with every mode, and the host can pick Cinder Spire in rooms and offline sorties. Each match builds its mine from a shared seed, so all pilots see the same world.

### Lobby and crew tools

- **Find a game (quick-play queue):** The Find a game button on the home screen checks for an open mine to join first. If none is open, the pilot waits in a short server-side queue for about a minute: a second waiting pilot starts one shared public room with them, and if no partner arrives in 35 seconds the pilot gets a new public room. The queue box shows how many pilots are waiting, and Cancel leaves the queue.
- **Fill empty slots with bots:** The host can turn on Fill empty slots with bots in every mode. In Anarchy and Team Anarchy the game adds hostile robots for every empty pilot slot, up to six. In Mine Run it fills empty pilot slots with wingman drones, up to four. Pilots who drop in mid-match get the same bots and the same crew size the launch used.
- **Reconnect:** If the realtime link drops, or a background tab wakes up, the game retries, rejoins the room and resyncs crew state from the host.
- Four-character room codes, invite links and an Open Mines list.
- Private rooms hidden from Open Mines; pilots join with the code.
- Host room settings: mode, layout, robot difficulty, max pilots, kill target, round timer, bots (wingmen 0-4 in Mine Run, hostile robots 0-6 in PvP), fill bots, match modifier, reactor defense (relays on or off), Mine Run objective, Core Warden Prime boss and mine hazards.
- Ready flags, auto-start when every online pilot is ready, and auto-rematch between runs.
- Team switch, host kick, host handover and live crew chat in the lobby.
- Invite friends to your room, mute or report pilots, and vote kick in the lobby.
- Non-preset API values (for example a 4-kill target or a 2-minute round) still show in the host settings selects.

### Combat and pickups

- **Primary weapons:** Pulse Laser, Spreadfire, Plasma Cannon.
- **Secondary weapons:** Concussion, Seeker.
- **Flares:** Decoy incoming missiles.
- **Pickups:** Shield, Energy and Ammo recharge.
- **Power-ups:** Overdrive (damage x1.75), Afterburner (speed boost) and Repair Kit (full restore).
- **Robot types:** Spider Drone, Wasp Interceptor, Driller, Sentry Turret, War Monger and Core Warden. Difficulty (Cadet, Pilot, Ace) scales health, damage and reactor strength.

### Records and awards

- Sector records on the home screen: top pilots, fastest escapes and recent runs, with map, mode and season filters and per-map records.
- **Seasons:** The leaderboard runs on UTC calendar months. The season picker shows the current month, the last six months and All time. The top list, recent runs, fastest escapes and per-map records follow the chosen season; the all-time top list and the awards stay all time. Past season winners are kept on the records panel. An invalid or future season falls back to the current month.
- **Pilot record:** The Pilot record button on the home screen opens your career page: level, XP and title, totals (missions, escapes, wins, win rate, kills, deaths, best score, career time), per-map bests and your last 20 runs.
- Awards for Top Gun (kills), Escape Artist (escapes), High Score (best score) and Veteran (missions).
- **Play counts:** The server counts signed-in pilots, rooms created, rooms started, runs logged, queue joins, daily runs started and finished, reports sent, offline imports, offline launches, offline finishes, install clicks and tutorials finished. Counts are stored per UTC day. Admins see the last 7 days on `/admin/reports`. Clients post the offline, install and tutorial events to `POST /api/metrics`, which needs no sign-in and only accepts the four listed events.
- Scores, kills, deaths, escapes and mission counts persist in D1. Run history stays in the leaderboard even after its old room is cleaned up.

### Communication

- In-game crew chat with `Enter`. In Team Anarchy, chat goes to your squad by default; use `/all` to message everyone.
- Quick radio lines on `Z` (Attack), `G` (Defend), `H` (Help) and `J` (Nice).
- Location pings on `V` with a custom label and color (Attack, Defend, Exit route, and more).
- Downed pilots call for help, and revives show in the feed.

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
| `1` `2` `3` / `X` | Select or cycle weapons |
| `F` | Deploy a flare |
| `Tab` or `M` | Tactical map |
| `R` (hold near a downed ally) | Revive in Mine Run |
| `V` | Ping the location ahead of you |
| `Z` / `G` / `H` / `J` | Quick radio: attack, defend, help, nice |
| `Enter` | Open crew chat |
| `Esc` | Release the mouse / pause menu and settings |

The pause menu has mouse sensitivity, field of view (60–110), master volume, music volume, invert Y, flight assist, mute, HUD scale, colour palette, render scale, effects quality, touch controls, visual alert cues, glow/bloom, auto performance, Performance/Quality presets and key rebinding. A connected gamepad works too: left stick aims, right stick thrusts, bumpers roll, triggers fire, `A` boosts, `B` fires a flare, and `X` / `Y` cycle weapons.

On phones and tablets, touch controls add a FLY stick, an AIM pad and buttons for FIRE, MSL, BOOST, FLARE, NEXT, MAP, up/down, roll left/right and pause.

## Getting started

You need Node.js and npm. Wrangler 4.148.0 and esbuild 0.28.2 are dev dependencies and install with the project.

```bash
git clone https://github.com/DCMiner-80/deep-descent.git
cd deep-descent
npm install
npm run dev
```

`npm run dev` builds the bundle and starts two local Workers:

- The app on `http://localhost:8787`
- The Freebuff Realtime helper on port `8788`

Open `http://localhost:8787`. For local two-player tests, open two browser tabs and add `?dev=alice` and `?dev=bob` to the URL. This local guest login is only for development; it is disabled on deployed sites unless explicitly configured.

Local data stays in `.wrangler/state`.

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Build, then start the local realtime helper and app Worker. |
| `npm run build` | Bundle the browser app, CSS, fonts and Worker into `dist/`. |
| `npm run check` | Syntax-check all source files, verify HUD element IDs and game method calls, then run a production build. |
| `npm test` | Run the Node test suite: shared rules (XP, unlocks, challenges, result validation, chat filter, keybinds), Worker routes and helpers, map layouts and tutorial tracks. |
| `npm run smoke` | Check a deployed site (default production) for the app shell, assets, health, session, service worker and manifest. Use `npm run smoke -- --local` to reuse or start the local Workers and run a two-client room flow. |

`dist/` is generated and is not committed. GitHub Actions runs `npm run check`, `npm test` and the local smoke test on every push and pull request. A second workflow runs the live production smoke check every 15 minutes (after the repository is pushed to GitHub).

## Project layout

```text
public/index.html          App shell, screens, HUD markup and manual
public/sw.js               Service worker: caches the app shell and static files for offline play
public/manifest.webmanifest App manifest: installable app name, icons and colors
public/icons/              App icons (192, 512 and maskable 512 PNG)
src/client/main.js         Boot, auth screens, lobby UI, settings, chat, results, offline play, social UI
src/client/styles.css      App styles
src/client/tutorial.js     Flight School onboarding (basic and advanced tracks)
src/client/touch.js        On-screen touch controls for phones and tablets
src/client/resultcard.js   After-action result card PNG generator
src/shared/config.js       Modes, weapons, robots, power-ups and shared helpers
src/shared/features.js     Shared rules: ship classes, loadouts, cosmetics, XP, challenges, validation, chat filter, keybinds, palettes, crew scaling, modifiers, daily run and seasons
src/game/game.js           Match lifecycle, flight, weapons, revive, extraction, networking
src/game/host.js           Host simulation for robots, relays, reactor and escape timer
src/game/level.js          Mine layouts, spawn points, pickups and collision helpers
src/game/models.js         Procedural Three.js ships, robots, reactor, exit pad and pickups
src/game/hud.js            Radar, tactical map and HUD drawing helpers
src/game/effects.js        Explosions, sparks, engine glows and visual effects
src/game/audio.js          Procedural Web Audio sound effects and the looping retro soundtrack
src/game/net.js            HTTP API client and realtime room socket wrapper
src/worker.js              Worker API: auth, rooms, realtime tickets, results, D1 schema
public assets              index.html and anything copied into dist/public
freebuff-realtime/         Local and managed Freebuff Realtime helper (see its README)
scripts/build.mjs          Bundles the app and stamps the service worker cache name with a build hash.
scripts/check.mjs          Syntax, HUD and method checks plus a production build.
scripts/smoke.mjs          Post-deploy checks and the local two-client room smoke test.
scripts/icons.mjs          Regenerates the app icons with no extra dependencies.
tests/                     Node test suite (node --test): features, api, maps, gameplay, worker routes and tutorial
tests/features.test.mjs   Shared rules, offline import payload, Find a game pick, crew scaling, daily run and season helpers
tests/api.test.mjs        Worker pure helpers, admin HTML and fake D1 route checks
tests/gameplay.test.mjs   Match modifiers, crew scaling and wingman drones in the mine builder
tests/maps.test.mjs       Layout guards for all five mines
tests/worker-*.test.mjs   Route tests: daily run, queue, blocks, profile, seasons, reports, suspends, metrics, modifiers and result confirmation
tests/tutorial.test.mjs   Flight school tracks
.github/workflows/ci.yml   CI workflow: check, tests and local smoke on push and pull requests
.github/workflows/uptime.yml  Scheduled production smoke check every 15 minutes
freebuff-site.json         Freebuff Sites deploy manifest
wrangler.jsonc             Local Wrangler configuration (not used by Sites)
```

## Architecture

- **Client:** Three.js renders the 3D scene. Gameplay, flight physics, weapons and effects run in `src/game/`. The browser bundle is built with esbuild from `src/client/main.js` into `dist/public/app.js`.
- **Realtime reconnect:** The Freebuff Realtime client retries the ticket and socket with backoff, and retries at once when the browser comes back online or the tab becomes visible. After a drop during a match, the game requests a full state sync from the host, re-sends presence and resumes. Routine ticket renewal does not count as a host change.
- **Offline app and install:** A service worker (`public/sw.js`) precaches the shell, app bundle, styles, manifest and icons under a cache name stamped with a build hash. Page loads try the network first and fall back to the cached shell, including when the origin answers with a 5xx error. `/api/*`, `/auth/*` and `/admin/*` are never cached, and realtime sockets pass through. The build stamps the hash into `dist/public/sw.js` on every build, so a new deploy replaces the old cache.
- **Match host:** The lowest-numbered online pilot acts as the match host. In Mine Run the host simulation owns robot state, shield relays, reactor health and the 90 second meltdown timer, and shares snapshots over the realtime channel. Other pilots send positions, shots and events such as pickups and damage. If the host leaves, host command moves to the next online pilot.
- **Worker (`src/worker.js`):** Serves the static assets and handles `/api/*` routes: session, user profile and loadout, pilot profile and match history, offline progress import, rooms (create, join, leave, settings, ready, team, kick, vote-kick, state snapshots, start, finish, confirm, ping), leaderboard with map/mode/season filters, challenges, Mine of the Day (daily board, start and finish), quick-play queue (join, status, leave), account blocks, social (friends, requests, invites, recent pilots), reports, play counts (`POST /api/metrics`), health and realtime tickets. `/admin/reports` serves the report review page for admins, with report status, suspends and the 7-day play counts table; `POST /admin/users/:sub/suspend` applies or lifts a suspension. Writes require a same-origin request. Room actions are scoped to the signed-in `user.sub`. Room creation, joins, queue joins, friend requests, invites, reports and client metrics have per-pilot or per-IP rate limits.
- **Server match referee:** The Worker stores the match clock and host state snapshots for each online room and checks room rule ownership (host only settings and start). It does not run the full flight physics. Each finished run is validated against the match clock, kill target, stat limits and the PvP kills-versus-deaths check before the Worker logs the run. The finisher and already-confirmed crew members are awarded at once; other crew members are awarded from their own confirmation or after the 30 second fallback.
- **Database:** Cloudflare D1 (`DB` binding) with tables `users`, `rooms`, `room_members`, `runs`, `friendships`, `room_invites`, `reports`, `kick_votes`, `run_participants`, `rate_events`, `match_queue`, `blocks`, `daily_runs`, `daily_starts`, `result_confirmations`, `account_actions` and `metrics`. Schema setup and additive migrations run lazily on the first API request. Additive migrations add report review fields, report target user and match ids, suspension fields, the one-time offline import flag, the fill-bots switch, the launched bot count and crew size, the room modifier, the `rate_events` table and the new feature tables. Old rooms are cleaned up, but `runs` are kept for leaderboard history. Stale queue rows, daily starts older than two days and old result confirmations are pruned during room cleanup.
- **Realtime:** Freebuff Realtime (`REALTIME` binding) rooms named `room:<CODE>`. The Worker validates membership before issuing a one-use ticket. Room lifecycle events are published by the Worker, and pilots broadcast presence, sync batches, shots, pings and chat over the room socket. In local dev, the browser connects through the app Worker's `/api/realtime/socket` proxy.
- **Auth:** Freebuff OIDC through `@freebuff/auth`. The production site uses the Freebuff auth issuer and client ID; local development uses guest identity only.

## Deployment

The game is deployed on **Freebuff Sites** at https://deep-descent-x0e4wn.freebuff.site.

- Build output: `dist/worker.js` (Worker module) and `dist/public/` (static assets, including `sw.js`, `manifest.webmanifest` and `icons/`), described by `freebuff-site.json` with `realtime: true`.
- Freebuff Sites injects the `DB` (D1), `REALTIME` and `ASSETS` bindings and the auth settings on deploy.
- Optional: set `ADMIN_SUBS` in the site environment to the comma-separated Freebuff user IDs (`sub` values) that may review reports at `/admin/reports`. If it is not set, nobody can open the reports page.
- After each deploy, run `npm run smoke` (defaults to the production URL) or `npm run smoke -- --url <origin>`. It bypasses caches, prints one line per check and exits non-zero on failure. A 502 "Site unavailable" answer means the origin needs a redeploy. The Uptime workflow runs the same check against production every 15 minutes once the repository is pushed to GitHub; check the Actions tab for failures.
- For any other Workers deployment, provide:
  - a D1 database bound as `DB`,
  - a Freebuff Realtime Durable Object binding as `REALTIME` (the helper source is in `freebuff-realtime/`),
  - static assets bound as `ASSETS`,
  - `APP_ORIGIN` set to the public origin,
  - Freebuff auth environment values (client ID, issuer).
- Run `npm run build` before deploying. The production build is the same bundle checked by `npm run check`.
- Preview and production are separate environments with separate D1 databases.

## Verification

Run `npm run check` to verify syntax, HUD ID consistency, game method resolution and the production build. Run `npm test` to run the Node test suite. Run `npm run smoke -- --local` to build, start the local Workers and run the static checks plus a two-client room flow. CI runs all three on every push and pull request. For a manual end-to-end test, run `npm run dev`, open two tabs with `?dev=alice` and `?dev=bob`, create a room, join it in the second tab, and test lobby settings, chat and a match. You can also open the home screen and launch an offline solo sortie without signing in.

## Built with

- [Three.js](https://threejs.org/) for 3D rendering
- [esbuild](https://esbuild.github.io/) for bundling
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) for local Workers development
- [Freebuff Sites](https://freebuff.com/) for hosting, D1, auth and realtime
- Orbitron and Rajdhani fonts via Fontsource

Deep Descent is a fan-style project inspired by the classic Descent series. It is not affiliated with the original rights holders.
