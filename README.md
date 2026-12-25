# Deep Descent

Deep Descent is a browser-based 3D 6DOF mine shooter inspired by classic Descent games. Fly a ship through underground mines, fight robots and rival pilots, and extract before the reactor melts down. It runs in the browser with WebGL and supports real-time multiplayer over the internet.

**Play now:** https://deep-descent-x0e4wn.freebuff.site

**Play now — no account** is the main button on the landing page. It starts offline solo at once. Sign-in is only needed for online rooms and saved progress.

## Download desktop app

Windows, Linux and macOS builds are on the [Releases page](https://github.com/DCMiner-80/deep-descent/releases/latest). The current release is **v1.2.0**.

| OS | File |
| --- | --- |
| Windows (x64) | `Deep-Descent-Setup-<version>.exe` installer |
| Linux (x64) | `Deep-Descent-<version>-linux-x86_64.AppImage` or `Deep-Descent-<version>-linux-amd64.deb` |
| macOS (Intel and Apple silicon) | `Deep-Descent-<version>-mac-x64.dmg`, `-mac-arm64.dmg` or `.zip` |

The desktop app loads the live game site (https://deep-descent-x0e4wn.freebuff.site) when the internet is available. When the site cannot be reached, it falls back to a bundled copy of the game in `desktop/web/` and opens it with `?offline=1`; that copy needs no internet and no account. Start the app with `--offline` or set `DD_OFFLINE=1` to always use the bundled copy. The bundle is built by `node desktop/prepare-offline.mjs` (or `npm run prepare:web` in `desktop/`); the release workflow runs it before packaging. Release v1.1.1 and older were thin windows that loaded the live site. Release v1.2.0 and newer include the bundled offline copy. Desktop data (offline progress, settings) is kept in the app profile folder, separate from the browser.

Releases are not code-signed. On Windows, if SmartScreen warns, pick **More info** then **Run anyway**. On macOS, right-click the app and pick **Open**, or allow it in **System Settings → Privacy & Security**. On Linux, run the AppImage or install the `.deb`.

Desktop source is in `desktop/`. Build from source with `cd desktop && npm ci && npm run dist:win` (or `dist:linux`, `dist:mac`). Pushing a `v*` tag runs `.github/workflows/release.yml`, builds all three platforms and creates a GitHub Release.

## Launch media and outreach

- **Landing page media:** The landing page has a Media section with a 44-second gameplay trailer (`public/assets/media/deep-descent-trailer.mp4`, built from real in-game captures with a generated score) and six screenshots: `screenshot-guided-run.jpg`, `screenshot-mine-flight.jpg`, `screenshot-solo-anarchy.jpg`, `screenshot-survival.jpg`, `screenshot-expedition.jpg` and `screenshot-tactical-map.jpg`. `screenshot-home.jpg` shows the new landing page.
- **Discord link:** The hero has a community Discord button. It stays hidden until `COMMUNITY_DISCORD_URL` in `src/client/main.js` is set to a valid invite URL.
- **Launch kit and portals:** `docs/launch-kit.md` has community drafts, rules, Mine Night copy and the owner checklist. `docs/portal-submission.md` has the portal rules and build plan for itch.io, CrazyGames, Poki and GameDistribution.
- **Ads are on hold:** No paid ads run now. Decide after 4 to 6 weeks with `/admin/reports` (returning pilots and the funnel: pilots, rooms, daily and weekly runs, offline launches and finishes).
- **Owner actions still needed:** Posting to Reddit, DescentBB, itch.io and portals needs the owner's accounts. Creating the Discord server and sending streamer messages also need the owner.

## Features

### Game modes

- **Mine Run (Co-op, up to 8 pilots):** Shield relays cut reactor damage to 35% until both relays are destroyed, then the reactor core can be finished off. When the reactor falls, the 90 second meltdown starts and every living pilot must reach the unlocked exit pad to extract. The host can also turn the relay shields off. Downed pilots can be revived by an ally holding `R` within 17 m, or they rebuild automatically after 18 seconds.
- **Anarchy (free-for-all):** Set a kill target, an optional round timer, and up to 6 robots. The first pilot to the kill target wins, or the pilot with the most kills when time runs out.
- **Team Anarchy:** Cyan Squad fights Orange Squad with no friendly fire. Teams auto-balance on join, pilots can switch squads in the lobby, team kills add to the squad score, and ships, nameplates and HUD use squad colors.
- **Survival:** A co-op or solo defense mode on any mine layout. Ten robot waves assault the reactor. Kill robots before they reach the core, because every robot close to the reactor drains its health. Clearing wave 10 wins the run; reactor health at 0 ends it. Pilots pick an upgrade card every third wave. Survival rooms and offline sorties share the same wingman picker and hazard rules.
- **Practice range:** A solo drill on Foundry Ring. No crew, no rankings.
- **Offline solo (no account needed):** Play Mine Run, Anarchy or Team Anarchy against bots from the landing screen or the home screen. Offline sorties save XP, unlocks, local challenges and recent runs in this browser only. After the first visit the game also starts with no connection, and a supported browser can install it as an app.
- **Offline progress import:** When you sign in on a device that has offline sorties, the home screen offers a one-time import of offline XP to your account. The server recomputes the XP from the saved runs; local records stay on the device.
- **Play now with no account:** The main button on the landing page starts an offline mission at once. Sign-in is only for online rooms, friends and saved account progress.
- **Expedition (offline solo):** Chain 3 mines (Descent) or 5 mines (Deep Descent) in one run. Each stage is a co-op Mine Run with a rotating objective and modifier, rising difficulty (Cadet up to Ace) and a boss on the final mine. The next stage starts with carried shield damage (same percentage, never below 25% of the shield cap) and every upgrade card from the previous stage. One local run record is saved when the expedition ends. Run XP gets a multiplier that grows with progress through the chain, up to +50%.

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
- **Unique callsigns:** Callsigns are unique inside a room. If a pilot joins with a callsign that is already in use, the server adds a number to it (`Bob 2`, `Bob 3`).
- **Account block list:** Block a pilot from the crew list, your friends list or recent pilots. Blocks are saved on your account, so they apply on every device. A blocked pilot cannot join your room, is hidden from your open mines, is never matched with you in the queue, and their chat is hidden from you. Blocking also removes a friendship and pending invites between the two pilots. Manage blocks in the social panel; the list holds up to 100 pilots.
- **Reports that link the player:** A report looks up the reported callsign in the room roster and saves the target user ID, room code and match number. If the callsign is not in the room, the report is still saved.
- **Suspends:** On `/admin/reports` an admin can suspend a linked account for 1 hour, 1 day, 7 days or 30 days, or lift a suspension. Suspended pilots get a "suspended" message with the end time when they try to create or join a room, start or join the queue, open a realtime link, start a daily run or use room actions. They are removed from rooms and the queue when suspended, and all write actions (social, blocks, reports, loadout, offline import, push, rooms and queue) are refused. Every suspension and lift is saved in an audit log, and the admin page lists suspended accounts.
- **Chat filter:** Chat text is cleaned and common profanity is masked.
- **Rate limits:** Room creation, room launches, room finishes, room joins, queue joins, friend requests, crew invites, reports, party create/join, replay uploads, seed create/start, share links, push test sends and client error reports have per-pilot or per-IP limits. Over the limit, the request is refused and the pilot sees a "wait a moment" message.
- **Report review:** Reports stay in the database. Pilots whose user IDs are listed in the `ADMIN_SUBS` environment variable can open `/admin/reports` to read reports, set each one to new, reviewed, dismissed or actioned, suspend accounts and see the play counts table.
- **Moderator notes and match summary:** Each report row shows the logged run summary for its room and match number (mode, map, outcome, score, duration and pilot stats). Admins can add a short note (up to 300 characters) with the status change. The note is saved on the report.
- **My reports (pilot feedback):** Signed-in pilots can open **My reports** on the home screen. It lists their last 10 reports with the current status and the moderator note once the report is no longer new. When an admin changes a report status, the reporter gets a Web Push notification if they enabled notifications.

### Accessibility, graphics and touch

- **Flight school:** A short interactive tutorial on the practice range teaches mouse capture, thrust, weapons, the map and the pause menu. New pilots see a prompt on the home screen. After the basics, an advanced track teaches the afterburner, flares, pings and radio, then a short briefing on relays, Core Warden Prime, hazards and revives. Every advanced lesson has a Next lesson button for touch and gamepad players.
- **Guided first Mine Run (default start):** **Play now** on the landing page starts the guided first run for new pilots, and the **Guided first run** button on the home screen starts it again at any time. It is an offline solo Mine Run on Abyss Mine at Cadet difficulty with two wingmen and a four-step card: move, break a shield relay, damage the reactor, then escape through the exit. The game reads your live state for each step. Finishing saves a local `dd_tutorial_coop_done` flag, marks the button as done and sends the `coop_tutorial_done` metric. After that, Play now uses the default offline Mine Run settings.
- **Text size and screen shake:** The pause menu has a text size setting (Normal or Large) that scales the interface, and a Screen shake toggle. Turning screen shake off removes camera shake during hits and explosions.
- **Gamepad status:** A status line in the pause menu shows the connected gamepad name or "No gamepad detected". It updates when a gamepad connects or disconnects.
- **Languages:** The interface is available in English, Spanish and Portuguese. Use the language selector in the home header or in the pause menu. The choice is saved in this browser (`dd_lang`).
- **Keybinds:** Remap the main flight, weapon, map and radio keys in the pause menu. Arrow keys and digits 1-3 keep their standard behaviour, and mouse buttons and gamepads stay standard.
- **Colour palettes:** Default, deuteranopia, protanopia, tritanopia and high-contrast palettes.
- **HUD scale:** Scale the HUD corner panels from 80% to 130%.
- **Visual alert cues:** Toggle the alarm frame, screen vignettes and radio banner.
- **Graphics options:** Render scale, glow/bloom toggle, effects quality and one-click Performance and Quality modes. Auto performance is on by default: when the frame rate drops during a match, it lowers the display quality for that match without changing your saved settings.
- **Quality pass:** Effects quality **High** turns on a shadow pass (ships, robots and pickups cast shadows on mine surfaces), walls, floors, ceilings and ship hulls use cached procedural bump textures, and world sounds are 3D positioned (see Audio).
- **Touch controls:** On-screen sticks and buttons for phones and tablets, with Auto, Always on and Off modes. The HUD adapts to small screens.

### Result cards and validation

- **Result card:** Save your after-action report as a PNG image from the results screen.
- **Share result:** The results screen has a **Share result** button. It creates a short link (`/s/CODE`) to a public result page with Open Graph and Twitter tags, shows the link with a copy button, and uses the device share sheet when the browser supports `navigator.share`. Shared links work without sign-in. Supported kinds are match, daily, weekly, seed and offline runs; seed cards also show the seed code. Shared pages escape all user text and are cached for 5 minutes.
- **Server validation:** The Worker checks each online result against the match clock, the kill target and plausible stat limits for the match duration. In Anarchy and Team Anarchy, total kills cannot be higher than total deaths in the same match. Invalid results are rejected and earn no XP. Only the room host (or a member after the host has been offline for over 80 seconds) can finish and log a match. Room launches and match finishes have per-pilot rate limits.
- **Replay check and XP cap:** When a replay is stored for the room and match, the finish request cross-checks it (mode, duration within 20 seconds, per-pilot kill, death and escape counts) and rejects a mismatch with `422 invalid_result`. The game uploads the replay before it asks the server to log the run. A run finished without a stored valid replay is still logged, but its XP is capped at 300 per pilot. Confirmed rows, and rows awarded by the 30 second fallback, are clamped to the same plausible stat limits.
- **Per-pilot result confirmation:** The pilot who finishes the run is awarded right away. Other signed-in crew members confirm their own result from the results screen; the server then awards them the lower of the reported and confirmed score, kills and deaths, and the escape counts only if both agree. If a pilot never confirms, the reported row is awarded after a 30 second grace period so XP is not lost when a tab closes.
- **Match referee:** The Worker keeps the match clock and saved state snapshots for online rooms, checks who owns the host role, and awards XP and unlocks when a run is logged.
- **Daily/weekly challenges and records:** Home screen records can be filtered by map, mode and season, and include per-map records.

### Parties

- **Stay together:** Up to 4 pilots can form a party. Create a party to get a six-character code, or enter a friend's code to join. The panel shows the members, the leader and a leave button. Members who joined through a code can be removed by the leader.
- **Find game with party:** The leader presses **Find game with party**. The Worker opens a public co-op room and puts the whole party in the lobby (`POST /api/party/queue`). The room code is saved on the party, and every member's home screen polls `GET /api/party` every 2.5 seconds and enters that room automatically. A second queue press reuses the same lobby room while it is still open. If the leader leaves, the oldest remaining member becomes leader. Other members get a "Party ready" push notification when a new room opens.

### Weekly community mine and share-a-seed challenges

- **Weekly community mine:** Every ISO week (UTC, Monday 00:00 to the next Monday) gives all pilots the same co-op seed, map, difficulty, objective and modifier. The home screen shows the current week's rules, a countdown, the top 10 pilots (best run per pilot), your best run and past winners (last 7 weeks). Runs use a single-use weekly start token, the same stat checks as the daily run, and a limit of 30 runs per pilot per week. The weekly board is stored in `weekly_runs` and `weekly_starts`.
- **Mine Night:** Every Saturday 19:00–21:00 UTC is Mine Night, tied to the weekly community mine. The landing page shows the window; the home screen shows the next window with a countdown and a LIVE NOW status during the window. Play the weekly community seed with other pilots during those two hours.
- **Share-a-seed challenges:** Any signed-in pilot can create a challenge with a map, difficulty, objective, modifier, an optional seed number and an optional title (32 characters). The Worker returns a six-character code. Other pilots open the challenge by code (or with a `?seed=CODE` link on the home screen) and see its rules, play count, top 10 and their own best run. Playing a seed challenge issues a start token, checks the run like a daily run and increments the play count on finish. Creating, starting and finishing are signed-in actions with rate limits.

### Match replays and server checks

- **Recorder:** During a run the game records the map outline, a position sample for each human pilot every 1.5 seconds (up to 2000 samples) and a timeline of events: kills, deaths, escapes, relays, reactor hits and objectives. Kill, death and escape events are written at the same places that update the scoreboard counters, so their counts match the reported result rows.
- **Upload and server check:** After an online room match, the room host uploads the replay to `POST /api/rooms/:code/replay` right before the finish request (best effort). Replays are accepted while the match is playing or after it finishes, up to 200,000 characters and 1500 events, and are pruned after 7 days. If the run is already logged, the upload is checked at once and rejected with `422 invalid_result` on a mismatch. When a replay is stored before the finish request, the finish route cross-checks the replay (mode, duration within 20 seconds, per-pilot kill, death and escape counts) before logging the run.
- **Viewer:** The results screen and the room results panel have a **Watch replay** button. The replay viewer draws the map rectangles, pilot trails, callsigns and event markers on a 2D canvas, with play/pause, seek, 0.5x to 4x speed and a clickable event list. Replays are visible to room members only.

### Client error tracking and admin funnel

- **Client error reports:** The client sends uncaught errors and unhandled promise rejections to `POST /api/client-errors` (at most 5 per page load, signed-in or guest, same-origin only). The Worker limits message, source, path and stack lengths, rate-limits per IP and per pilot (20 per 10 minutes), stores rows in `client_errors` for 14 days and never stores secrets from the report body.
- **Admin tables:** `/admin/reports` adds a **CLIENT ERRORS** table (last 20 errors, escaped) and a **FUNNEL** table built from metric totals: pilots (signed-in pilots to rooms created, started and finished), daily start to finish, weekly start to finish, seeds created to started and finished, offline launch to finish, party created to queued, plus counters for pushes sent, guided first runs done, replays saved and share links created. Each step shows its share of the first step.

### Browser notifications (Web Push)

- **Settings toggle:** The pause menu has a **Browser notifications** checkbox with a status line and a **Send test notification** button. Turning it on asks for browser permission, registers the service worker, subscribes through `PushManager` with the server's VAPID public key and saves the subscription with `POST /api/push/subscribe`. Turning it off unsubscribes on the server and in the browser. Browsers without Push support show a clear status message.
- **Delivery:** The Worker sends standard Web Push messages with VAPID (ES256 JWT) and RFC 8291 `aes128gcm` encryption built only on WebCrypto. The VAPID keypair is generated once and stored in `push_config`. Subscriptions are accepted only for known push services (Google FCM, Apple, Mozilla, Windows WNS). Each pilot can keep up to 5 subscriptions; subscriptions that answer 404 or 410 are deleted. Pushes are sent for friend requests, room invites, party rooms ready and report status changes. `POST /api/push/test` sends a test notification to the caller's own subscriptions.
- **No scheduler:** Event pushes are sent while the Worker handles the matching request. The site has no cron trigger, so scheduled pushes (for example a new weekly seed or season end) need an external scheduled request or a cron job. Closed browsers receive pushes only when the browser's push service is reachable and the user has granted permission.

### Audio

- All sound is synthesized at runtime with Web Audio. The game ships with no audio files.
- World sounds are 3D positioned: enemy shots, explosions, robot hits and pickups use Web Audio PannerNode with the camera position and heading as the listener.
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

- **Find a game (quick-play queue):** The Find a game button on the home screen checks for an open mine to join first. If none is open, the pilot waits in a short server-side queue: a second waiting pilot starts one shared public room with them. If no other pilot joins within 25 seconds, the Worker opens a public room with the pilot and three wingman bots (up to four crew) and the game launches it for the host, so a solo pilot is in a match in under a minute. The queue box shows how many pilots are waiting, and Cancel leaves the queue. The Open Mines panel on the home screen shows how many pilots are online and lists open rooms.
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

- **Primary weapons:** Pulse Laser, Spreadfire, Plasma Cannon and Railgun (slow, high damage, pierces up to two extra targets).
- **Secondary weapons:** Concussion, Seeker, Proximity Mine (drifts to a stop and detonates near enemies) and Swarm Pod (three homing mini-missiles). Every loadout carries a different mix; loadouts list the new weapons.
- **Weapon auto-upgrade:** Each weapon gains levels during a run from the damage it deals (levels 1-5). Each level adds +15% damage and +4% fire rate for that weapon. The HUD shows the level, and a level-up toast announces it.
- **Upgrade cards:** After each shield relay falls in Mine Run, every third Survival wave, and every fourth PvP kill, a pilot picks one of three cards. Cards: High-Yield Rounds (+18% damage), Rapid Cyclers (+12% fire rate), Hull Plating (+25 max shield), Shield Regen, Thruster Tune (+10% speed), Capacitor Bank (-20% energy cost), Ordnance Rack (+1 secondary ammo) and Weapon Overclock (+1 level to every weapon). Press `1`, `2` or `3`, or click a card. Upgrades last for the run.
- **Intel Core (bonus objective):** Each Mine Run and Survival match hides an optional intel core in a side room, marked on the radar. Picking it up awards 500 score.
- **Damage and missile warnings:** A red arc points toward the source of recent damage. Enemy homing missiles trigger a pulsing arc, a beep and a MISSILE LOCK label.
- **Flares:** Decoy incoming missiles.
- **Pickups:** Shield, Energy and Ammo recharge.
- **Power-ups:** Overdrive (damage x1.75), Afterburner (speed boost) and Repair Kit (full restore).
- **Robot types:** Spider Drone, Wasp Interceptor, Driller, Sentry Turret, War Monger and Core Warden, plus Stinger (fast kamikaze that explodes), Bulwark (frontal shield cuts front damage to 30%; flank it) and Seeder (lays slow drifting mines). Difficulty (Cadet, Pilot, Ace) scales health, damage and reactor strength.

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

### Voice chat

- Opt-in full-duplex voice chat works in online room lobbies and during online matches, with up to 8 pilots in a room.
- Audio travels directly between browsers over WebRTC (peer-to-peer). The room socket carries only connection setup messages. The server does not store or relay voice audio.
- Click **Join voice** in the lobby top bar or in the game HUD. The browser asks for microphone permission. **Leave voice** stops the microphone. Press `N` during online play to mute or unmute your mic. Mute and deafen buttons sit next to Join voice.
- The voice panel lists every pilot in the channel and highlights who is speaking. Pilots you mute or block locally are left out of your voice session: they are skipped when they try to join, and they are dropped if you mute or block them while connected.
- Voice chat needs HTTPS (or localhost) and a browser with WebRTC and microphone support (for example a current version of Chrome, Edge, Firefox or Safari). Offline sorties, the offline desktop shell and the portal build show no voice controls.
- By default the client uses public STUN servers. On strict networks, set optional Worker variables or secrets: `VOICE_TURN_URL` (one or more `turn:` or `turns:` URLs separated by commas or spaces, up to 3), `VOICE_TURN_USERNAME` and `VOICE_TURN_CREDENTIAL`. The client reads them from `GET /api/voice/ice`, which needs sign-in and answers with `Cache-Control: private, no-store`. Without TURN configured, the route returns STUN only. Every signed-in member can read this ICE config, so keep the TURN username and credential secret and prefer short-lived TURN credentials.

### Community growth features (December 2026)

- **Daily rival ghost:** Mine of the Day stores the day's best run path (`daily_ghosts` table) and plays it as a ghost ship on the next run. `POST /api/daily/start` returns the ghost; `POST /api/daily/finish` accepts `ghost` samples `[t, x, y, z]` (validated by shared helpers, max 400 points).
- **Named bot pilots:** offline Anarchy and Team Anarchy use six named pilots with Cadet/Pilot/Ace skill tiers, a damage and fire-rate upgrade every fourth kill, and a rival line on the results screen. The home screen has an **Anarchy now** button for a one-click match against five bot pilots.
- **Save clip:** press `K` in a match or use **Save clip** on the results screen to download up to the last 15 seconds of the game canvas as a WebM file when the browser supports `MediaRecorder` and `canvas.captureStream`. The clip records at up to 1280×720 and adds a small caption with callsign, mode, map, score, kills, deaths and match time. The in-game HUD is not in the video. Code is in `src/client/clip.js`.
- **Beat-my-run links:** public share pages (`/s/CODE`) add a button into the same mine: `/?seed=CODE` for seeds, `/?daily=1` for the daily mine, `/?weekly=1` for the weekly mine, and `/?play=1&mode=&map=&diff=&mod=&objective=&seed=` for offline runs (same mode, map, difficulty, modifier, objective and seed). The client reads these URL flags on boot.
- **Public watch page:** `/watch` (`public/watch.html`) polls the public `GET /api/watch` route every 2 seconds and shows public live rooms with a scoreboard and a top-down map. Only non-private rooms with a host snapshot up to 5 minutes old appear; no sign-in is needed.
- **Weekly Chaos rule and season track:** shared helpers pick one rotating Anarchy rule each ISO week from `CHAOS_RULES` (Railgun Duel, Low Gravity, Hazard Storm, Thin Shields) on a set map, playable offline from the home screen against five bot pilots. The season track panel lists cosmetic rewards by level for the current month. New modifiers `rail` and `lowg` work in rooms, seeds and offline sorties.
- **Mine Night rewards:** while the Saturday 19:00–21:00 UTC window is live, online room results, Mine of the Day runs and local offline runs earn double XP (`mineNightXp`, cap 5000). Every finished run in the window (online, daily, weekly community seed, seed challenge or offline sortie) earns the grant-only **Mine Night** ship skin (`cosmetic_grants` table); a skin earned offline is carried to the account when the pilot imports offline progress. The landing page shows a countdown banner with the online count from `GET /api/public/stats`. `POST /api/cron/mine-night` sends one Web Push reminder per subscribed pilot in the 1–35 minute window before the 19:00 UTC start; it needs the Worker secret `CRON_SECRET` and the new `mine-night-reminder.yml` workflow, which needs the matching GitHub secret `CRON_SECRET`. Weekly community seed and seed challenge runs do not award account XP (existing rule), so only the skin applies there.
- **Portal guest pack and Discord posts:** `?portal=1` (or `?guest=1`) hides sign-in, Discord, GitHub, install and watch buttons and keeps offline solo play. `npm run pack:portal` writes `dist/portal/deep-descent-portal.zip` and `dist/portal/ITCH_PAGE.md` for itch.io; the packed `index.html` forces guest mode automatically, so no query flag is needed on the host. `GET /api/community/digest` feeds `npm run discord:digest` (`scripts/discord-digest.mjs`), which posts the daily mine, weekly mine and Mine Night reminder to the `DISCORD_WEBHOOK_URL` GitHub secret through `community-digest.yml`. The community Discord invite is still set with `COMMUNITY_DISCORD_URL` in `src/client/main.js`. Setup steps: `docs/community-bot.md`.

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
| `Tab` or `M` | Tactical map |
| `R` (hold near a downed ally) | Revive in Mine Run |
| `V` | Ping the location ahead of you |
| `Z` / `G` / `H` / `J` | Quick radio: attack, defend, help, nice |
| `Enter` | Open crew chat |
| `N` | Mute or unmute your voice mic (online rooms) |
| `Esc` | Release the mouse / pause menu and settings |

The pause menu has mouse sensitivity, field of view (60–110), master volume, music volume, invert Y, flight assist, mute, HUD scale, colour palette, render scale, effects quality, touch controls, visual alert cues, glow/bloom, auto performance, Performance/Quality presets, text size, screen shake, browser notifications, language, gamepad status and key rebinding. A connected gamepad works too: left stick aims, right stick thrusts, bumpers roll, triggers fire, `A` boosts, `B` fires a flare, and `X` / `Y` cycle weapons.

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
| `node desktop/prepare-offline.mjs` | Copy the built game into `desktop/web/` for the offline desktop fallback (the desktop dist scripts run it automatically). |
| `npm run check` | Syntax-check all source files, verify HUD element IDs and game method calls, then run a production build. |
| `npm test` | Run the Node test suite: shared rules (XP, unlocks, challenges, result validation, chat filter, keybinds, weekly seed, seed challenges, replays), Worker routes and helpers (including parties, weekly, seeds, replays, share links, push, client errors and admin tools), Web Push crypto (RFC 8291 test vector), i18n dictionaries and client wiring, map layouts and tutorial tracks. |
| `npm run smoke` | Check a deployed site (default production) for the app shell, assets, health, session, service worker and manifest. Use `npm run smoke -- --local` to reuse or start the local Workers and run a two-client room flow. |

`dist/` is generated and is not committed. GitHub Actions runs `npm run check`, `npm test` and the local smoke test on every push and pull request. A second workflow runs the live production smoke check every 15 minutes (after the repository is pushed to GitHub).

## Project layout

```text
public/index.html          App shell, screens, HUD markup and manual
public/sw.js               Service worker: caches the app shell and static files for offline play; handles push and notificationclick
public/manifest.webmanifest App manifest: installable app name, icons and colors
public/icons/              App icons (192, 512 and maskable 512 PNG)
public/assets/media/       Landing page gameplay trailer (MP4) and six screenshots
src/client/main.js         Boot, auth screens, lobby UI, settings, chat, results, offline play, social UI, parties, weekly/seed panels, sharing, reports, error tracking
src/client/styles.css      App styles
src/client/tutorial.js     Flight School onboarding (basic, advanced and guided first Mine Run tracks)
src/client/touch.js        On-screen touch controls for phones and tablets
src/client/resultcard.js   After-action result card PNG generator
src/client/i18n.js         English, Spanish and Portuguese interface dictionaries and language switching
src/client/replay.js       Canvas replay viewer (map outline, pilot trails, events, seek and speed)
src/client/push.js         Browser notification permission, PushManager subscription and test send
src/shared/config.js       Modes, weapons, robots, power-ups and shared helpers
src/shared/features.js     Shared rules: ship classes, loadouts, cosmetics, XP, challenges, validation, chat filter, keybinds, palettes, crew scaling, modifiers, daily run, weekly run, seed rules, replay validation and seasons
src/game/game.js           Match lifecycle, flight, weapons, revive, extraction, networking
src/game/host.js           Host simulation for robots, relays, reactor and escape timer
src/game/level.js          Mine layouts, spawn points, pickups and collision helpers
src/game/models.js         Procedural Three.js ships, robots, reactor, exit pad and pickups
src/game/hud.js            Radar, tactical map and HUD drawing helpers
src/game/effects.js        Explosions, sparks, engine glows and visual effects
src/game/audio.js          Procedural Web Audio sound effects and the looping retro soundtrack
src/game/carry.js          Expedition carry helpers: shield share and upgrade normalization
src/game/net.js            HTTP API client and realtime room socket wrapper
src/worker.js              Worker API: auth, rooms, realtime tickets, results, D1 schema
public assets              index.html and anything copied into dist/public
freebuff-realtime/         Local and managed Freebuff Realtime helper (see its README)
cloudflare-redirect/      Cloudflare Worker for the short link https://deep-descent.dcminer80.dpdns.org (see its README)
scripts/build.mjs          Bundles the app and stamps the service worker cache name with a build hash.
scripts/check.mjs          Syntax, HUD and method checks plus a production build.
scripts/smoke.mjs          Post-deploy checks and the local two-client room smoke test.
scripts/icons.mjs          Regenerates the app icons with no extra dependencies.
tests/                     Node test suite (node --test): features, api, maps, gameplay, worker routes and tutorial
tests/features.test.mjs   Shared rules, offline import payload, Find a game pick, crew scaling, daily run and season helpers
tests/api.test.mjs        Worker pure helpers, admin HTML and fake D1 route checks
tests/gameplay.test.mjs   Match modifiers, crew scaling and wingman drones in the mine builder
tests/maps.test.mjs       Layout guards for all five mines
tests/worker-*.test.mjs   Route tests: daily run, queue, blocks, profile, seasons, reports, suspends, metrics, modifiers, result confirmation and Batch 2 routes
tests/features-batch2.test.mjs  Weekly/seed/replay helpers, i18n completeness, HTML ids, net.js methods and client wiring checks
tests/push-crypto.test.mjs      Web Push crypto: base64url, VAPID JWT and RFC 8291 Appendix A test vector
tests/tutorial.test.mjs   Flight school tracks
tests/expedition.test.mjs, tests/game-expedition.test.mjs, tests/mine-night.test.mjs, tests/client-play.test.mjs, tests/client-expedition.test.mjs, tests/worker-quickplay.test.mjs, tests/desktop-offline.test.mjs, tests/graphics-audio.test.mjs  Launch tests: Expedition, Mine Night, Play now, quick-play solo wingmen, offline desktop, graphics and audio
desktop/offline.cjs        Electron offline fallback helpers
desktop/prepare-offline.mjs Copies the built game into desktop/web for the bundled offline copy
docs/launch-kit.md         Launch kit: community rules, drafts, Mine Night copy, owner checklist
docs/portal-submission.md  Portal rules and build plan (itch.io, CrazyGames, Poki, GameDistribution)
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
- **Worker (`src/worker.js`):** Serves the static assets and handles `/api/*` routes: session, user profile and loadout, pilot profile and match history, offline progress import, rooms (create, join, leave, settings, ready, team, kick, vote-kick, state snapshots, start, finish, confirm, ping), leaderboard with map/mode/season filters, challenges, Mine of the Day (daily board, start and finish), quick-play queue (join, status, leave), account blocks, social (friends, requests, invites, recent pilots), reports, play counts (`POST /api/metrics`), health and realtime tickets. `/admin/reports` serves the report review page for admins, with report status, admin notes, run summaries, suspends, the 7-day play counts table, the funnel table and the client errors table; `POST /admin/users/:sub/suspend` applies or lifts a suspension. Writes require a same-origin request. Room actions are scoped to the signed-in `user.sub`. Room creation, joins, queue joins, friend requests, invites, reports, party writes, replay uploads, seed writes, share links, push tests, client errors and client metrics have per-pilot or per-IP rate limits.
- **Batch 2 routes:** Parties: `GET /api/party`, `POST /api/party/create`, `POST /api/party/join`, `POST /api/party/leave`, `POST /api/party/kick`, `POST /api/party/queue`. Weekly mine: `GET /api/weekly`, `POST /api/weekly/start`, `POST /api/weekly/finish`. Seed challenges: `POST /api/seeds`, `GET /api/seeds/:code`, `POST /api/seeds/:code/start`, `POST /api/seeds/:code/finish`. Replays: `POST /api/rooms/:code/replay`, `GET /api/rooms/:code/replay?matchId=`. Client errors: `POST /api/client-errors` (guest allowed, same-origin). Reports: `GET /api/reports/mine`. Share: `POST /api/share` and public `GET /s/:code` (Open Graph HTML page rendered before auth, cached for 5 minutes). Web Push: `GET /api/push/status`, `POST /api/push/subscribe`, `POST /api/push/unsubscribe`, `POST /api/push/test`. Push helpers (`base64UrlEncode`, `base64UrlDecode`, `generateVapidKeys`, `vapidAuthHeader`, `derivePushKeys`, `encryptPushPayload`, `encryptPushPayloadWith`) and `buildFunnel` are exported for tests.
- **New metrics:** `party_created`, `party_joined`, `party_queued`, `weekly_started`, `weekly_finished`, `seed_created`, `seed_started`, `seed_finished`, `replay_saved`, `share_created`, `push_sent` and `coop_tutorial_done` (client-allowed metric event) are added to the play counts and admin funnel.
- **Server match referee:** The Worker stores the match clock and host state snapshots for each online room and checks room rule ownership (host only settings and start). It does not run the full flight physics. Each finished run is validated against the match clock, kill target, stat limits and the PvP kills-versus-deaths check before the Worker logs the run. The finisher and already-confirmed crew members are awarded at once; other crew members are awarded from their own confirmation or after the 30 second fallback.
- **Database:** Cloudflare D1 (`DB` binding) with tables `users`, `rooms`, `room_members`, `runs`, `friendships`, `room_invites`, `reports`, `kick_votes`, `run_participants`, `rate_events`, `match_queue`, `blocks`, `daily_runs`, `daily_starts`, `result_confirmations`, `account_actions`, `metrics`, `parties`, `party_members`, `weekly_runs`, `weekly_starts`, `seed_challenges`, `seed_starts`, `seed_runs`, `match_replays`, `client_errors`, `push_subscriptions`, `push_config` and `share_cards`. Schema setup and additive migrations run lazily on the first API request that uses the database, in one batch with one retry; static assets and `/api/health` do not wait for it. Additive migrations add report review fields, report target user and match ids, the `reports.admin_note` column, suspension fields, the one-time offline import flag, the fill-bots switch, the launched bot count and crew size, the room modifier, the `rate_events` table and the Batch 2 feature tables. Old rooms are cleaned up, but `runs` are kept for leaderboard history. Stale queue rows, daily starts older than two days, old result confirmations, stale parties (after 6 hours or 15 minutes without a seen user), client errors older than 14 days and seeded weekly/seed tokens are pruned or single-use.
- **Realtime:** Freebuff Realtime (`REALTIME` binding) rooms named `room:<CODE>`. The Worker validates membership before issuing a one-use ticket. Room lifecycle events are published by the Worker, and pilots broadcast presence, sync batches, shots, pings and chat over the room socket. In local dev, the browser connects through the app Worker's `/api/realtime/socket` proxy.
- **Auth:** Freebuff OIDC through `@freebuff/auth`. The production site uses the Freebuff auth issuer and client ID; local development uses guest identity only.

## Deployment

The game is deployed on **Freebuff Sites** at https://deep-descent-x0e4wn.freebuff.site.

- Build output: `dist/worker.js` (Worker module) and `dist/public/` (static assets, including `sw.js`, `manifest.webmanifest` and `icons/`), described by `freebuff-site.json` with `realtime: true`.
- Freebuff Sites injects the `DB` (D1), `REALTIME` and `ASSETS` bindings and the auth settings on deploy.
- Optional: set `ADMIN_SUBS` in the site environment to the comma-separated Freebuff user IDs (`sub` values) that may review reports at `/admin/reports`. If it is not set, nobody can open the reports page.
- Optional voice relay: set Worker variables or secrets `VOICE_TURN_URL`, `VOICE_TURN_USERNAME` and `VOICE_TURN_CREDENTIAL` to add a TURN server for strict networks. Without them, voice chat uses public STUN only. Every signed-in member can read these values from `GET /api/voice/ice`, so treat the username and credential as secrets and prefer short-lived TURN credentials.
- Discord link: set `COMMUNITY_DISCORD_URL` in `src/client/main.js` to a permanent invite URL and rebuild. The Discord button stays hidden while it is empty.
- Desktop releases: run `node desktop/prepare-offline.mjs` before packaging so `desktop/web/` has the current build; the release workflow does this automatically.
- After each deploy, run `npm run smoke` (defaults to the production URL) or `npm run smoke -- --url <origin>`. It bypasses caches, prints one line per check and exits non-zero on failure. A 502 "Site unavailable" answer means the origin needs a redeploy. The Uptime workflow runs the same check against production every 15 minutes once the repository is pushed to GitHub; check the Actions tab for failures.
- For any other Workers deployment, provide:
  - a D1 database bound as `DB`,
  - a Freebuff Realtime Durable Object binding as `REALTIME` (the helper source is in `freebuff-realtime/`),
  - static assets bound as `ASSETS`,
  - `APP_ORIGIN` set to the public origin,
  - Freebuff auth environment values (client ID, issuer).
- Run `npm run build` before deploying. The production build is the same bundle checked by `npm run check`.
- Preview and production are separate environments with separate D1 databases.
- Short link: a separate Cloudflare Worker in `cloudflare-redirect/` sends `https://deep-descent.dcminer80.dpdns.org` to the production URL with a 302 redirect. It is not part of the game deploy. To change it, see `cloudflare-redirect/README.md`.

## Verification

Run `npm run check` to verify syntax, HUD ID consistency, game method resolution and the production build. Run `npm test` to run the Node test suite. Run `npm run smoke -- --local` to build, start the local Workers and run the static checks plus a two-client room flow. CI runs all three on every push and pull request. For a manual end-to-end test, run `npm run dev`, open two tabs with `?dev=alice` and `?dev=bob`, create a room, join it in the second tab, and test lobby settings, chat and a match. You can also open the home screen and launch an offline solo sortie without signing in.

**Launch features check (local, v1.2.0):** `npm run check` passes (syntax 19/19, 63 HUD IDs, methods resolve, build ok) and `npm test` passes 279/279. `node desktop/prepare-offline.mjs` copies 46 files (about 15.6 MB, including the trailer) into `desktop/web/`. The offline flows were run in headless Chrome against the static build: Guided first run, default Mine Run, solo Anarchy (6 bots), Survival and Expedition (5 mines) all started, the game clock advanced and there were no page exceptions. The landing page Media section was checked in Chrome: six 1600×900 screenshots load, the anchor link scrolls to the section, and the trailer reports 44.0 s at 1920×1080 and plays.

**Packaged desktop app (v1.2.0, local):** `npm run dist:win` in `desktop/` built the NSIS installer `Deep-Descent-Setup-1.2.0.exe` and the `win-unpacked` app. The packaged `win-unpacked` app was launched with `--offline` and inspected over the Chrome DevTools protocol: it loaded `file:///.../resources/app.asar/web/index.html?offline=1`, showed the hero with "Play now — no account" and no sign-in button, and made zero HTTP(S) requests. With the network set to offline in DevTools, clicking Play now started the Guided First Run (HUD visible, Step 1/4 "Move your ship", clock advanced from 00:01 to 00:04) with no console errors. The only failed request was a background metrics beacon to `file:///C:/api/metrics`, which has no effect on play. The installer wizard itself was not run; the test used the packaged `win-unpacked` files.

**Signed-in home (local, real Worker + D1 + realtime):** Two dev guest sessions were run in headless Chrome against the local Worker with the real D1 database and realtime helper. Alice's home showed "1 pilot online" and no open rooms. After Bob signed in, the count changed to "2 pilots online"; Bob created an open room "Night Shift QA" (code 3KHH, Mine Run, Abyss Mine, Lobby), and Alice's home then showed "2 pilots online" and the room card "3KHH Night Shift QA … Pilot · 1/8 pilots · host bob … JOIN" with no console errors. `/api/rooms` returned the same room and `online: 2`.

**Trailer audio (local check):** In headless Chrome with real clicks on the built landing page, the page music ran at gain 0.5, dropped to 0.0001 while the trailer played (trailer audio stayed unmuted and decoding), and returned to about 0.49 when the trailer paused. Clicking the trailer on a fresh page did not start the music. The fix is `GameAudio.setMusicPaused` in `src/game/audio.js` plus the trailer event listeners and pointer guard in `src/client/main.js`.

**Not verified in this pass:** the signed-in home on the live site with a real Freebuff account (no Freebuff account session was available on this machine; production was checked signed out), pointer-lock mouse play in a visible browser, and real portal or community posting (needs owner accounts).

## Built with

- [Three.js](https://threejs.org/) for 3D rendering
- [esbuild](https://esbuild.github.io/) for bundling
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) for local Workers development
- [Freebuff Sites](https://freebuff.com/) for hosting, D1, auth and realtime
- Orbitron and Rajdhani fonts via Fontsource

Deep Descent is a fan-style project inspired by the classic Descent series. It is not affiliated with the original rights holders.
