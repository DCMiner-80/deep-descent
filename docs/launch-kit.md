# Deep Descent — Launch Kit

Prepared December 2026. Companion file: [portal-submission.md](portal-submission.md).

**Recommended order:** fix first impressions in the game (done in this release) → create a Discord server → publish on itch.io → post in 6DOF/Descent communities → apply for CrazyGames Basic Launch → pitch small streamers → only then consider other portals and paid ads.

---

## 1. Fact sheet

**One-line pitch:** Deep Descent is a free browser 6DOF mine shooter: fly a ship through hostile underground mines with up to eight pilots, raid the Leviathan, pull off a Core Heist, fire ship ultimates, break the reactor and escape the meltdown.

**Description (3 sentences):**
Deep Descent is a browser-based 3D six-degrees-of-freedom (6DOF) shooter inspired by classic Descent games. Fly with a crew in Mine Run co-op, wake and kill the Leviathan in Leviathan Raid, defend the reactor in Survival, or fight free-for-all and squad battles in Anarchy. Play now in your browser with no account, or sign in with Freebuff for online rooms, friends, saved progress and the weekly World Eater community raid.

**Feature bullets**
- **Mine Run (co-op, up to 8 pilots):** break two shield relays, destroy the reactor, escape before the meltdown. Revive downed allies or rebuild after 18 seconds.
- **Leviathan Raid (co-op, up to 8 pilots):** break the shield relays to wake the Leviathan, bring it down through three phases while it calls in escorts, then escape the meltdown. Works offline and online.
- **Anarchy (free-for-all) and Team Anarchy (Cyan Squad vs Orange Squad):** kill target, round timer, hostile bots up to 6.
- **Survival:** ten robot waves assault the reactor; wave 10 is Sudden Death, a Core Warden Prime boss with escorts. Pick an upgrade card every third wave.
- **Core Heist (Mine Run objective):** break the relays, pull the reactor core loose and carry it to the landing bay. The carrier flies slower and the reactor cannot be destroyed instead.
- **Ship ultimates:** damage dealt charges a meter. When it is full, press `B` to fire your class ultimate: Scout Phase Dash, Vanguard Aegis Dome or Juggernaut Quake Slam.
- **Weapon evolutions and finisher cam:** a weapon that reaches level 5 evolves for the rest of the run (for example Pulse Laser becomes Twin Storm and Railgun becomes Nova Lance). The deciding blow in a match gets a short slow-motion finisher shot.
- **Mine events and props:** blackout, cave-in, gravity surge and lava surge events in PvE matches. Fuel tanks explode when shot and supply crates pay score.
- **Weekly community raid:** every UTC week all pilots share one boss, the World Eater. Each finished online run with a verified replay deals damage to its health pool; 2,500 damage in a week earns the World Eater badge. The home screen shows its health and top contributors.
- **5 mine layouts:** Abyss Mine (17 rooms), Foundry Ring, Crossfire, Glass Trench and Cinder Spire.
- **Objectives and boss:** Core Run, Black Box, Hold the Drill, Core Heist, mine hazards and the optional three-phase Core Warden Prime boss.
- **Ships and loadouts:** Scout, Vanguard, Juggernaut; Skirmisher, Breacher, Lancer; 8 weapons (Pulse Laser, Spreadfire, Plasma Cannon, Railgun, Concussion, Seeker, Proximity Mine, Swarm Pod); weapon auto-upgrades and upgrade cards.
- **Robots:** 9 types including Stinger (kamikaze), Bulwark (flank it) and Seeder (lays mines).
- **Wingman drones:** 0–4 allied drones that escort and shoot robots.
- **Daily and weekly goals:** Mine of the Day, weekly community mine, share-a-seed challenges, daily/weekly challenges, monthly seasons and records.
- **Extra modes:** Practice range, offline solo vs bots, guided first run, Flight School tutorial.
- **Online features:** rooms with 4-letter codes, quick-play queue, parties, friends, invites, chat, pings, radio lines, vote kick, reports, blocks, browser notifications, drop-in to running co-op and raid rooms, and 3D spectate.
- **Replays and sharing:** 2D replay viewer, result card PNG, share links (`/s/CODE`).
- **Accessibility and options:** 3 languages (English, Spanish, Portuguese), colour palettes, key remapping, gamepad support, touch controls, HUD scale, text size, screen shake toggle, Performance/Quality presets.
- **Offline:** installable web app, plus desktop builds for Windows, Linux and macOS (the desktop app now carries the game files and falls back to offline mode when the site cannot be reached).
- **Audio:** original retro synth soundtrack and sound effects, synthesized at runtime with Web Audio.

**Controls (quick version)**

| Input | Action |
| --- | --- |
| `W A S D` | Thrust forward/back, strafe left/right |
| `Space` / `C` | Ascend / descend |
| `Q` / `E` | Roll left / right |
| Mouse / arrow keys | Pitch and yaw (click the view to lock the mouse) |
| `Shift` | Afterburner |
| Left / right mouse | Fire primary / secondary |
| `1` `2` `3` `4`, `X` | Select primary, cycle secondary |
| `F` | Flare |
| `B` | Fire your ship's ultimate when the meter is full |
| `Tab` or `M` | Tactical map |
| `V`, `Z` `G` `H` `J` | Location ping, quick radio |
| `Enter` | Crew chat |
| `Esc` | Pause menu and settings |

**Links**
- Play now (browser, free): https://deep-descent-x0e4wn.freebuff.site
- Source code: https://github.com/DCMiner-80/deep-descent
- Desktop downloads: https://github.com/DCMiner-80/deep-descent/releases/latest

**Facts you can quote**
- Free in the browser, no download and no account needed to start playing.
- Runs on WebGL in modern desktop and mobile browsers; keyboard/mouse, gamepad and touch controls.
- The game ships with no external model or audio files: visuals and audio are generated at runtime in code. The browser bundle is one `app.js` of about 1.2 MB, plus styles, fonts and icons.
- The desktop app is a thin Electron window with the game files bundled for offline play, for Windows (x64), Linux (x64) and macOS (Intel and Apple silicon). Builds are not code-signed (SmartScreen/macOS Gatekeeper warnings are expected; see the README).
- Online play uses Freebuff sign-in. Play now (guided first run), offline solo and Expedition need no account; the practice range and Flight School open from the home screen after sign-in.
- The current web and desktop release is v1.3.0 (in-game BUILD 2.8).

---

## 2. What is new in v1.3.0 (BUILD 2.8)

- **Leviathan Raid (co-op, up to 8 pilots):** break two shield relays to wake the Leviathan, bring it down through three phases while it calls in escorts, then escape the meltdown. Works offline and online.
- **Core Heist (Mine Run objective):** break the relays, pull the reactor core loose and carry it to the landing bay. The carrier flies slower and the reactor cannot be destroyed instead.
- **Ship ultimates:** damage dealt charges a meter. When it is full, press `B` to fire your class ultimate: Scout Phase Dash, Vanguard Aegis Dome or Juggernaut Quake Slam.
- **Weapon evolutions and finisher cam:** a weapon that reaches level 5 evolves for the rest of the run (for example Pulse Laser becomes Twin Storm and Railgun becomes Nova Lance). The deciding blow in a match gets a short slow-motion finisher shot.
- **Mine events and destructible props:** blackout, cave-in, gravity surge and lava surge events in PvE matches. Fuel tanks explode when shot and supply crates pay score.
- **World Eater community raid:** every UTC week all pilots share one boss. Each finished online run with a verified replay deals damage to its health pool; 2,500 damage in a week earns the World Eater badge. The home screen shows its health and top contributors.
- **Drop in and 3D spectate:** Open Mines marks running co-op and raid rooms with a free slot. Press Drop in to join in progress, or Watch live to spectate in 3D without taking a crew slot.
- **Sudden Death:** wave 10 of Survival wakes a Core Warden Prime boss and its escorts.
- **Version:** web and desktop builds are v1.3.0 (in-game BUILD 2.8).

---

## 3. Weekly Mine Night

**When:** every Saturday, 19:00–21:00 UTC (2 hours). The window sits inside the same ISO week as the weekly community mine, so players can run the weekly seed together.

**How it works today:** no scheduling service is needed. The game shows a countdown and a live banner on the home screen. The weekly mine board is already live all week.

**Discord announcement (copy):**

> **⛏ MINE NIGHT — Saturday 19:00–21:00 UTC**
> Crew up for the weekly community mine! Everyone gets the same map, objective and modifier. Bring wingmen, bring friends, or use Find a game — if no one joins, the game launches with wingmen.
> Play: https://deep-descent-x0e4wn.freebuff.site
> Weekly seed rules and top pilots: home screen → Weekly Community Seed.

**Reddit / social copy:**

> Mine Night is this Saturday, 19:00–21:00 UTC. Everyone plays the same weekly community mine in Deep Descent (free in the browser, no download). New pilots are welcome — press Play now and the guided run teaches the controls. Meet other pilots in the Find a game queue or share a room code.

**Before a Discord server exists:** post the announcement on the Reddit/community threads in this kit, and use the game's browser notifications (pause menu → Browser notifications) and the in-game weekly panel. Once the Discord server is live, pin the announcement and post a reminder 1 hour before the window.

---

## 4. Where to post (rules and drafts)

Rules below come from the 2026 research listed in section 8. Always re-read a subreddit's rules right before posting; rules change.

**Always:**
- Link directly to the game: https://deep-descent-x0e4wn.freebuff.site
- Say "free in the browser, no download, no account needed to start".
- Attach gameplay footage (video or GIF) or a real screenshot. Posting text only performs badly and breaks some subreddit rules.
- Ready media files are in `public/assets/media/`: `deep-descent-trailer.mp4` (29 s, 1920x1080, real gameplay with the original trailer score, music only) and six 1600x900 screenshots: `screenshot-leviathan-raid.jpg`, `screenshot-ultimate.jpg`, `screenshot-mine-event.jpg`, `screenshot-core-heist.jpg`, `screenshot-world-eater.jpg`, `screenshot-anarchy.jpg`. The trailer shows the Leviathan Raid, ship ultimates, mine events, Core Heist, solo Anarchy and the World Eater. `screenshot-world-eater.jpg` shows the real Community Raid panel with sample week data from a local test build (62% damage, seven pilots).
- Do not use generated/AI art as gameplay footage for subreddits that ban AI content.
- Post one place at a time and answer comments for a few hours.

### r/descent — start here
- **Audience:** ~727 weekly visitors; the exact Descent/6DOF community. Recent posts include 6DOF games inspired by Descent.
- **Rules:** no explicit self-promotion rule found. Join the community, comment for a few days, or ask the mods before posting. Do not drop a bare link.
- **Title:** "I made a free browser 6DOF mine shooter inspired by Descent — play in your tab, no download"
- **Body:** "Hi pilots — I grew up on Descent and built Deep Descent: 6DOF flight, mine layouts with reactor runs, shield relays, meltdown escapes, a three-phase boss, 8 weapons and 9 robot types. The v1.3.0 update adds a Leviathan Raid (wake it, kill it through three phases, escape), the Core Heist objective, ship ultimates on B, weapon evolutions at level 5, mine events and exploding fuel tanks. Co-op Mine Run takes up to 8 pilots with wingmen for empty slots; there is also Survival and free-for-all/team Anarchy, plus a weekly online World Eater boss that all pilots damage together. It runs in the browser (WebGL), Play now needs no account, and the weekly community mine gives everyone the same seed every week. I would love feedback from Descent veterans: flight feel, mine layouts, difficulty. Play: https://deep-descent-x0e4wn.freebuff.site — source: https://github.com/DCMiner-80/deep-descent"
- **Attach:** the 29-second v1.3.0 trailer, plus 2–3 screenshots such as `screenshot-leviathan-raid.jpg`, `screenshot-ultimate.jpg` and `screenshot-mine-event.jpg`.

### r/WebGames — direct browser game
- **Audience:** ~19K weekly visitors.
- **Rules:** direct browser-playable link only; title must start with the game's name; at most one verification step (Play now must not require sign-in); no AI-generated games; 3 months between reposts.
- **Title:** "Deep Descent — free 6DOF mine shooter, play in your browser with no download"
- **Body:** "Deep Descent is a free browser 3D 6DOF mine shooter. Press Play now and you are flying — no account, no download. Crew up for co-op Mine Run (up to 8 pilots, or wingmen when no one joins), wake and kill the Leviathan in Leviathan Raid, hold the reactor in Survival, or fight in Anarchy. The v1.3.0 update adds a Core Heist objective, ship ultimates on B, weapon evolutions, mine events and exploding fuel tanks. There is a guided first run for new pilots, gamepad and touch controls, a weekly community mine and the weekly World Eater boss (online). Online rooms use a free Freebuff sign-in; offline solo does not. Play: https://deep-descent-x0e4wn.freebuff.site"
- **Attach:** gameplay GIF (controls and shooting) in the post.
- **Note:** must be free and playable right now; single verification step only.

### r/playmygame — free playable build
- **Audience:** ~28K weekly visitors.
- **Rules:** free build playable now; include your role; direct game link; one post per month per project.
- **Title:** "[Browser] Deep Descent — free 6DOF mine shooter, co-op for up to 8 pilots"
- **Body:** "I am the developer. Deep Descent is a free browser 6DOF shooter: fly through underground mines, destroy shield relays and the reactor, then escape the meltdown. Play solo offline with wingmen, or sign in to crew up in online rooms. It has 5 mines and 5 online modes (Mine Run, Leviathan Raid, Anarchy, Team Anarchy, Survival), ship ultimates, weapon evolutions, mine events, hazards, upgrade cards, daily and weekly mines, an Expedition mode that chains 3 or 5 mines, and a weekly online World Eater boss for all pilots. Play now (no account): https://deep-descent-x0e4wn.freebuff.site"
- **Attach:** gameplay clip or 2–3 screenshots.

### r/indiegames — gameplay media required
- **Audience:** ~71K weekly visitors, 4.4K contributions.
- **Rules:** promotion must include an image, GIF or video of gameplay; at most 2 posts per week; devlogs, marketing commentary, social-channel promotion and generative-AI posts are banned. Keep the post about the game itself.
- **Title:** "Deep Descent — a free 6DOF mine shooter in your browser"
- **Body:** "Deep Descent is a browser 3D 6DOF shooter inspired by classic Descent. Fly a ship through five underground mines, break shield relays, destroy the reactor and escape the 90-second meltdown with your crew. It has 5 online modes (Mine Run co-op for 8, Leviathan Raid, Anarchy, Team Anarchy, Survival), 9 robot types, 8 weapons, upgrade cards, a three-phase boss, ship ultimates, weapon evolutions, mine events, and a weekly online World Eater community raid. Free to play, no download, no account needed for offline play. Play: https://deep-descent-x0e4wn.freebuff.site"
- **Attach:** 30–60 s gameplay video or GIF (required).

### r/IndieGaming — larger showcase
- **Audience:** ~195K weekly visitors, 8.8K contributions.
- **Rules:** account at least one week old with posting history; promotional posts limited to one every two weeks; include context; follow the sub's self-promotion rules.
- **Title:** "Deep Descent — 6DOF mine combat in the browser (free, co-op up to 8)"
- **Body:** "I built a browser 6DOF shooter inspired by Descent: mine layouts with reactors, relays and meltdown escapes, 9 robot types, 8 weapons, wingman drones, and a co-op mode for up to 8 pilots. The v1.3.0 update adds a Leviathan Raid, Core Heist, ship ultimates, weapon evolutions, mine events and a weekly online World Eater boss that all pilots damage together. Also Survival and PvP. The whole thing runs in a tab with WebGL, has an offline solo mode and a guided first run. Play: https://deep-descent-x0e4wn.freebuff.site"
- **Attach:** gameplay trailer clip + 2–3 screenshots.
- **Note:** only post if the account meets the age/history rule.

### r/FPS
- **Audience:** ~22K weekly visitors.
- **Rules:** developers are welcome to share FPS games with context and a flair; general self-promotion capped at twice a week.
- **Title:** "[Dev] Deep Descent — free 6DOF mine shooter, co-op for 8 in the browser"
- **Body:** "Deep Descent is a 3D 6DOF shooter in the spirit of Descent: no gravity, six axes of movement, robots in underground mines, 8 weapons and upgrade cards. The objective is to break the reactor and escape before the meltdown. Co-op runs up to 8 pilots with wingmen for empty slots, plus a Leviathan Raid boss fight, Core Heist, ship ultimates, mine events, PvP and Survival. A new weekly online World Eater boss lets every pilot chip the same health pool. Browser, free, no download. Play: https://deep-descent-x0e4wn.freebuff.site"
- **Attach:** gameplay clip; add developer flair.

### r/boomershooters
- **Audience:** ~23K weekly visitors.
- **Rules:** FPS content only; developer posts need two weeks between them; AI-generated content is banned; discussion community that allows advertising.
- **Title:** "Deep Descent — free browser 6DOF shooter (Descent-style mine runs)"
- **Body:** "Not a corridor shooter, but in the classic 6DOF family: fly through mine tunnels, fight 9 robot types, destroy the reactor and escape the meltdown. 5 layouts, 8 weapons, upgrade cards, a three-phase boss, ship ultimates on B, weapon evolutions, mine events and a Leviathan Raid. Solo offline or co-op for up to 8, plus the online weekly World Eater community boss. Free in the browser. Play: https://deep-descent-x0e4wn.freebuff.site"
- **Attach:** a short raw gameplay video (no AI-generated visuals).

### itch.io — Release announcements board
- **Rules:** use the Release announcements board for self-promotion; other boards are not the place.
- **Draft:** "We are live on itch! Deep Descent is a free browser 6DOF mine shooter — play it in your browser, no download. Version 1.3.0 adds the Leviathan Raid, Core Heist, ship ultimates, weapon evolutions, mine events and the weekly online World Eater community raid. Thanks for trying it — feedback welcome in the comments." Include the game page link and a GIF.
- **itch page copy:** use the fact sheet above; add the controls table, screenshots, and "Play in browser" button. HTML upload: ZIP with `index.html` at the root (limits: ≤1,000 files, ≤500 MB extracted, ≤200 MB per file).

### DescentBB — 6DoF Game Development forum
- **Audience:** long-running Descent bulletin board with a slower audience.
- **Draft:** a development thread rather than a one-off ad: introduce yourself, post the feature list, screenshots, and what feedback you want (flight feel, balance, controls). Reply to the thread with updates. Link: https://www.descentbb.net/viewforum.php?f=51

### IndieDB
- **How:** create a developer profile and add the game (https://www.indiedb.com/games/add); post one news article with the trailer and feature list.
- **Draft title:** "Deep Descent — free browser 6DOF mine shooter". Body: fact sheet summary + trailer + play link.

### Game Jolt
- **How:** add the game from the dashboard (https://gamejolt.com/dashboard/games/add); a thumbnail and maturity rating are required. Link back to the browser build.
- **Draft:** same as the itch page copy.

### Places to skip
- **r/gamedev:** rules prohibit showcase posts; use r/indiegames, r/playmygame or r/gamedevscreens instead.
- **r/6DoF:** it is about VR/volumetric video and photography, not games.
- **Poki / GameDistribution / CrazyGames:** do not post the main build there first. See portal-submission.md for their SDK, account and link rules.

---

## 5. Communities and Discords

| Community | Link | Notes |
| --- | --- | --- |
| Descent Rangers | https://discord.gg/zaPcjNj7Vy | Organised casual and co-op Descent play. Introduce yourself, share the game, and ask about a co-op night. |
| 6Hang | https://discord.gg/bHJdbczmtW | Casual Descent and other 6DOF games. Good place for feedback on flight feel. |
| 6DoF Online | https://discord.gg/cfU6JwAECh | Every 6DoF game is welcome (Descent, Overload, Geocore); Sol-C developers are present. The most natural place for online-room playtests. |
| r/Descent Discord | https://disdex.io/server/306906701649674244 | Listed at ~729 members; check whether the invite is current before sharing. |
| DescentBB | https://www.descentbb.net/ | Forum with a dedicated 6DoF Game Development section. |

**Etiquette:** read a server's rules and self-promotion channel first. Join, chat for a day, and ask moderators before posting a link. One short message with a clip beats repeated link drops. Offer something (a co-op night, playtest sessions, feedback requests) instead of only asking for players.

---

## 6. Streamer and YouTuber outreach

**Who:** small and mid-size retro, indie FPS, Descent and 6DOF channels (roughly 1K–50K subscribers) that already cover Descent-likes, six-axis shooters, browser games, or retro multiplayer. Check their last 5–10 videos first.

**Template:**

> **Subject:** Deep Descent — a free browser 6DOF shooter (Descent-style) for your channel
>
> Hi [Name],
> I watched your [video/stream title] and thought [one specific detail] was great — that is the kind of crowd my game is for.
> I made Deep Descent: a free 6DOF mine shooter that runs in the browser (no download, no key). You fly with up to 8 pilots, break a reactor, and escape the meltdown; v1.3.0 adds a Leviathan Raid, Core Heist, ship ultimates, mine events and an online weekly World Eater boss. There is also Survival and PvP.
> Trailer/clip: [link to the 30–60 s gameplay clip or landing page]
> Play: https://deep-descent-x0e4wn.freebuff.site
> No obligation at all — if you try it and like it, a short video would help a lot. Happy to answer questions or join a stream.

**How to find channels:** search YouTube/Twitch for "Descent", "Descent-like", "6DOF shooter", "Overload", "Sol Contingency", "retro shooter browser", "indie Friday" and check recent upload dates. Pick creators whose recent videos are active.

**Follow-up plan (3 steps):**
1. Day 0: send the personal message with the clip link.
2. Day 4–5: one short follow-up if no answer ("just boosting this once — here is a 30-second clip").
3. Week 2: if no response, stop and try another creator. Add anyone who replies to a thank-you list and tell them about Mine Night.

---

## 7. Portals

Do this after itch.io and the community posts, and only with a guest build (Play now must work with no account). Full matrix and rules: [portal-submission.md](portal-submission.md).

**Order:** itch.io (zero-friction home) → CrazyGames Basic Launch (guest build, SDK optional, ads off) → Poki (curated, account system and SDK required, restricted links/multiplayer) → GameDistribution (SDK mandatory, no external links/logins without agreement).

**What the owner must do:** create developer accounts on each portal, prepare a portal build with guest play, remove or gate Freebuff sign-in on portals that forbid external accounts, and keep portal-specific builds free of outside ad systems and outside links. Do not publish an ad-loaded build to any portal.

---

## 8. Ads decision

- **No paid ads for now.** Add them only after players come back on their own. Existing play counts and the funnel on `/admin/reports` (offline launches, daily/weekly starts and finishes, queue joins, party, replays, shares, tutorial completions) show whether people return.
- **No Google AdSense / H5 Games Ads inside the Electron desktop app.** Google's ad-placement policy prohibits Google ads in software applications including desktop applications; H5 Games Ads covers browsers and Android AdMob WebViews only. Sources: https://support.google.com/adsense/answer/1346295?hl=en and https://support.google.com/adsense/answer/9959170?hl=en .
- If ads are added later: banner or optional video only on the home/results screens, opt-in rewards for XP or cosmetics only, never in the HUD or during a match, plus a consent banner and a privacy policy page. Portal builds follow the portal's own SDK and ad rules instead.
- Re-check this decision after 4–6 weeks of launch metrics.

**Reference links used for the rules in this kit:**
- r/WebGames: https://www.reddit.com/r/WebGames/about · r/playmygame: https://www.reddit.com/r/playmygame/wiki/faq · r/indiegames: https://www.reddit.com/r/indiegames · r/IndieGaming: https://www.reddit.com/r/indiegaming/wiki/submit/ · r/FPS: https://www.reddit.com/r/FPS/about · r/boomershooters: https://www.reddit.com/r/boomershooters/about · r/descent: https://www.reddit.com/r/descent/about · r/gamedev: https://www.reddit.com/r/gamedev/about · r/6DoF: https://www.reddit.com/r/6DoF · Reddit self-promotion help: https://support.reddithelp.com/hc/en-us/articles/360043504051-Spam
- itch.io HTML5: https://itch.io/docs/creators/html5 · announcements board: https://itch.io/board/10022/release-announcements · quality guidelines: https://itch.io/docs/creators/quality-guidelines
- DescentBB 6DoF dev forum: https://www.descentbb.net/viewforum.php?f=51 · IndieDB: https://indiedb.com/games/add · Game Jolt: https://gamejolt.com/dashboard/games/add

---

## 9. Owner checklist

- [ ] Create the community Discord server; create a permanent invite; copy the URL; set it in the client `COMMUNITY_DISCORD_URL` constant (empty = link hidden); rebuild and deploy.
- [x] Record the final gameplay clip (30–60 s) and capture 4–6 screenshots after the graphics pass; put them in the landing page media section. — Done: `public/assets/media/deep-descent-trailer.mp4` (44 s) and six screenshots, shown in the landing page Media section.
- [x] Refresh the landing media for v1.3.0: record a 30–60 s clip and new screenshots that show the Leviathan Raid, an ultimate, mine events and the World Eater panel; replace the files in `public/assets/media/` and update the gallery captions. — Done: `deep-descent-trailer.mp4` is now 29 s and shows the Leviathan Raid, ship ultimates, mine events, Core Heist, solo Anarchy and the World Eater; six new 1600x900 screenshots replace the old set, and the landing Media section, captions and media note match.
- [ ] Create an itch.io creator account and publish the HTML5 page (ZIP of the built game with `index.html` at root); add cover, screenshots, controls and the fact sheet.
- [ ] Post the itch.io release announcement.
- [ ] Post in r/descent first (join or ask mods first), then r/WebGames and r/playmygame (respect each sub's frequency caps).
- [ ] Send 5–10 personalized streamer/YouTuber messages with the clip link.
- [ ] Announce the first Mine Night (Saturday 19:00–21:00 UTC) in every place you posted.
- [ ] Apply for CrazyGames Basic Launch with a guest-playable build.
- [ ] Decide on Poki / GameDistribution after the first month (needs portal-specific builds and account/link handling).
- [ ] After 4–6 weeks, review `/admin/reports` metrics (returning pilots, queue joins, offline launches/finishes, weekly starts) before spending on ads.
- [ ] Keep the version, README and release notes in step with each launch post.

---

## 10. Growth release additions

- **Daily rival ghost:** Mine of the Day stores the best run path for the day. The next pilot starts with a glowing ghost ship that repeats that run, so every daily run is a race against a visible rival. The home panel shows the ghost to beat.
- **Pilot bots with names and skills:** offline Anarchy and Team Anarchy use six named pilots (Rook, Vega, Nyx, Talon, Kestrel, Mako) with Cadet, Pilot and Ace skill tiers. Each bot picks up a damage and fire-rate upgrade every fourth kill. A bot gets a rival line on the results screen, and the home screen has an **Anarchy now** button for a full match in one click.
- **Save clip:** press `K` in a match or use **Save clip** on the results screen and the game saves up to the last 15 seconds of the game view as a `WebM` file (when the browser supports MediaRecorder). The file name includes the callsign and time. The clip records at up to 1280×720 and burns in a caption with callsign, mode, map, score, kills, deaths and match time. The in-game HUD is not in the video.
- **Beat-my-run links:** shared result pages (`/s/CODE`) now have a button that leads straight into the same mine: `Play this exact mine` for seed links, today's mine for daily links, this week's mine for weekly links, and a matching offline sortie for offline runs.
- **Public watch page:** `/watch` shows public online matches with a live scoreboard and a top-down map. Snapshots come from each room host every few seconds; private rooms are hidden and no sign-in is needed.
- **Chaos rule of the week:** one rule rotates every ISO week in Anarchy on a set map: Railgun Duel, Low Gravity, Hazard Storm or Thin Shields. The landing page and home screen show the current rule, and **Play chaos run** starts it at once against five bot pilots.
- **Mine Night rewards:** while the Saturday 19:00–21:00 UTC window is live, online room results, Mine of the Day runs and local offline runs earn double XP. Every finished run in the window (online, daily, weekly community seed, seed challenge or offline sortie) earns the grant-only **Mine Night** ship skin; a skin earned offline carries to the account on offline progress import. Weekly and seed challenge runs do not award account XP (existing rule). The landing page shows a Mine Night banner with a countdown and online count, and a scheduled workflow sends a browser push reminder in the window before the start.
- **Season reward track:** the home screen shows a season track with the skins, trails, badges and decals that unlock at levels 2 to 10, plus the next reward to chase.
- **Portal guest pack:** `?portal=1` gives a guest-only build, and `npm run pack:portal` makes `dist/portal/deep-descent-portal.zip` with page copy for itch.io. The packed `index.html` forces guest mode automatically, hides the watch link and keeps Play now on offline solo.
- **Discord community posts:** a workflow posts Mine of the Day, the weekly community mine and the Mine Night reminder through a Discord webhook. Setup steps are in `docs/community-bot.md`. Owning a Discord server, webhook and portal accounts still needs the owner.
