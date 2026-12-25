# Deep Descent — Portal Submission Matrix

Status: December 2026. Sources are linked at the bottom. Rules and rates change; re-check each portal's current requirements before submitting.

**Recommended order:** **itch.io** first (zero-friction home, no SDK, no approval queue) → **CrazyGames Basic Launch** second (guest build; SDK optional, ads off during Basic Launch) → **Poki** and **GameDistribution** later, only with portal-specific builds (their SDKs, account rules, link rules and multiplayer approval process).

---

## 1. Matrix

| | **itch.io** | **CrazyGames** | **Poki** | **GameDistribution** |
| --- | --- | --- | --- | --- |
| **How to submit** | Free creator account → New Game page → HTML Game kind → upload ZIP with `index.html` at root (or single HTML file) | Register in Developer Portal; upload web build + description, instructions, covers; QA → Basic Launch (limited audience 7–21 days) → possible Full Launch | Curated: submit team info + playable build or video through the share form; accepted teams upload, pass moderation, playtests, final review | Register on Developer Panel; add game; complete submission checklist; Request Activation |
| **SDK / ads** | No SDK. In-game ads tolerated only if unobtrusive | SDK optional for Basic Launch (ads off); SDK + game events mandatory for Full Launch; only CrazyGames SDK ads allowed; no external ad code | SDK and game events required for Web Fit and every release; Poki supplies all ads; no other ad system or in-app purchases | SDK mandatory for all games; serves pre-rolls and mid-rolls |
| **Accounts / login** | Third-party login walls discouraged unless necessary (server-backed saves is the given example). Our Freebuff sign-in is optional, so keep Play now as guest | Basic Launch: games with accounts must allow guests and disable external logins (email, Google, Facebook). Full Launch expects CrazyGames account linking | External account systems not allowed (no email/Google/Facebook login, no personal data collection); use Poki User Accounts module | Login requirements not permitted unless separately agreed; collecting player data, non-GD cookies, tracking/analytics is prohibited |
| **Multiplayer / servers** | No restriction found; server-backed play is fine | Room/status sharing, invite links and instant multiplayer are Full Implementation features; optional during Basic Launch | External multiplayer servers acceptable only after approval; in-game chat not allowed; strict profanity filter on names | Real multiplayer is the only exception to the no-external-hosting rule, and must be discussed with GameDistribution first |
| **Links out (Discord / GitHub)** | External links fine as project metadata; no blanket rule found against links inside the game | Discord/dev links only on the game menu, not the main CTA, and not to a playable web version; app-store links never allowed | External buttons must call `PokiSDK.openExternalLink('URL')`; in-game privacy-policy UI and hosted policy URL expected if linking out | Games submitted after 1 May 2021 may not contain outgoing links; social links and contact details banned |
| **Size / performance** | HTML5 ZIP: ≤1,000 files, ≤500 MB extracted, ≤200 MB per file, paths ≤240 chars | Initial download ≤50 MB, total ≤250 MB, ≤1,500 files; gameplay within 20 seconds if hosted externally; Chrome/Edge; smooth on a 4 GB Chromebook; text readable at 11 px; Full Launch expects gameplay in zero or one click | Desktop, mobile and tablet; 16:9 canvas; incognito resilience; initial download ≤5 MB and ≤8 MB total recommended; loading beyond 10 seconds loses players | Browser-compatible, HTTPS-ready, original; no numeric size cap published |
| **Review time** | Self-service; no approval queue found | No fixed initial-QA SLA published; updates usually processed the same working day; Basic Launch runs 7–21 days | Final review 1–2 weeks; total about 2–3 months including legal, QA, Soft Release, Global Release; Web Fit about 7 days | Up to one week per guidelines; dashboard warns up to three weeks at peak |
| **Revenue / payout** | Public HTML5 games take donations only (paid access must be Downloadable kind); default 10% share (configurable); $5 minimum balance after tax verification | No fixed percentage published; compensation set in the developer terms; monthly payouts via Tipalti; €100 minimum | Developer keeps 100% of revenue from players they bring directly; 50/50 on Poki-sourced players (per developer guide); wire or PayPal; no payout minimum published | 33% of net revenue to developer; payout threshold €100 per agreement (help center lists €50 PayPal / €100 bank); paid within 60 days after the month's report |
| **Exclusivity** | Non-exclusive | Non-exclusive by default; optional 2-month browser exclusivity for +50% compensation | Web-exclusive and non-exclusive deals exist; preferred web-exclusive deal defaults to 5 years (browser/open web, Discord, YouTube Playables; not Steam, mobile, consoles) | Non-exclusive; optional exclusivity brings extra marketing |
| **What our game needs** | HTML ZIP of the build; cover image; 4–6 screenshots; clip; controls; fact sheet; Play now works as guest already | Guest build (Play now without sign-in, online sign-in hidden or gated); Discord link on the menu only; SDK integration only if moving to Full Launch; quiet title flow into gameplay | Portal build with no Freebuff sign-in, no in-game chat, Poki SDK, mobile/touch pass, external multiplayer servers approved in advance, links via SDK + privacy policy; likely needs smaller initial load | Portal build with no sign-in, no outgoing links, no analytics/cookies beyond GD, SDK integration; online multiplayer must be agreed first; keep main site build separate |

---

## 2. What our game needs per portal

### itch.io (first)
- Build a ZIP of `dist/public` (index.html at the root) and upload it as an HTML Game.
- The current build already works as a guest: Play now starts offline solo; Freebuff sign-in is only needed for online rooms and saved progress.
- Public HTML5 pages can accept donations only. If a paid download is wanted later, publish a Downloadable desktop build as a separate page and keep the browser page free.
- Use the Release announcements board for launch posts.

### CrazyGames (second, Basic Launch)
- Submit a guest-playable build where Play now leads straight to gameplay with no account. Hide or gate the Freebuff sign-in button (external logins are not allowed in Basic Launch).
- SDK is optional for Basic Launch, so no ad integration is needed to get in. If accepted to Full Launch, integrate the CrazyGames SDK + game events and use CrazyGames account linking.
- Keep the Discord/GitHub link on the menu only, not as the main button, and do not link to another playable web version.
- Online rooms with Freebuff accounts will likely need to be hidden or adapted for the portal build; offline solo (including Leviathan Raid and Survival) and Expedition work without accounts, while Practice range and Flight School open from the signed-in home screen and are not in the guest build.

### Poki (later, portal build)
- External accounts and data collection are not allowed, and in-game chat is not allowed. The portal build would be the solo/offline experience (Play now, offline modes, Survival, Expedition) unless the online server is approved as an external resource and adapted to Poki accounts.
- Integrate the Poki SDK; use `PokiSDK.openExternalLink` for any outbound link and add an in-game privacy policy if linking out.
- Target a much smaller initial load than the current ~1 MB bundle (Poki recommends ≤5 MB initial and ≤8 MB total; the current bundle is well under that, but test on slow mobile).

### GameDistribution (later, portal build)
- SDK is mandatory; ads are served by GameDistribution, so keep our own ad plans off this build.
- No login requirements without a separate agreement; no player data, cookies or analytics beyond GD. A portal build would be offline-only (Play now, solo modes, Expedition) with data staying on the device.
- No outgoing links at all (remove Discord/GitHub links and any contact details).
- Online multiplayer needs prior agreement with GameDistribution; otherwise leave it out of this build.

---

## 3. Build plan

1. **Main web build** (https://deep-descent-x0e4wn.freebuff.site): full game with Freebuff sign-in, online rooms, friends, chat, Discord link (once the invite exists). Used for itch.io, Reddit/community posts and the desktop app.
2. **Guest portal build** (for CrazyGames Basic Launch): same app with a portal flag that forces guest mode: Play now leads to offline solo, online/sign-in buttons hidden, menu-only community links. No SDK required for Basic Launch.
3. **Portal SDK build** (only after a portal accepts): add the portal SDK, event calls and portal-specific account/link handling on top of the guest build. Do not include our own ad code in any portal build.
4. **Desktop build:** Electron app with bundled offline game; no Google ads inside the app.

**Media kit:** `public/assets/media/` has the 29-second v1.3.0 trailer (`deep-descent-trailer.mp4`) and six 1600x900 screenshots (Leviathan Raid, ship ultimates, mine events, Core Heist, World Eater, solo Anarchy) for portal pages and the itch.io page.

**Keep in mind:** the three portals all forbid outside ad systems inside their builds, require their own SDK/ads, and restrict external accounts and outgoing links. None of this blocks itch.io or the main site.

---

## 4. Key links

**itch.io:** https://itch.io/docs/creators/html5 · https://itch.io/docs/creators/getting-indexed · https://itch.io/docs/creators/quality-guidelines · https://itch.io/docs/creators/payments · https://itch.io/docs/creators/faq · https://itch.io/board/10022/release-announcements

**CrazyGames:** https://docs.crazygames.com/faq/ · https://docs.crazygames.com/requirements/technical · https://docs.crazygames.com/requirements/gameplay/ · https://docs.crazygames.com/requirements/account-integration · https://docs.crazygames.com/payouts · https://files.crazygames.com/documents/developer_terms_20260414.pdf

**Poki:** https://developers.poki.com/guide/share · https://developers.poki.com/guide/adding-your-game · https://developers.poki.com/guide/final-review · https://developers.poki.com/guide/requirements-quality · https://developers.poki.com/guide/external-resources-policy · https://developers.poki.com/guide/accounts · https://developers.poki.com/guide/revenue-deal-types · https://developers.poki.com/guide/payouts-billing · https://developers.poki.com/guide/web-engine

**GameDistribution:** https://gamedistribution.com/developers · https://static.gamedistribution.com/developer/developers-guidelines.html · https://static.gamedistribution.com/terms/developer.html · https://gamedistribution.com/developers/faq/general-questions/can-my-game-contain-outgoing-links · https://gamedistribution.com/developers/faq/general-questions/do-i-need-to-implement-any-sdkapi · https://gamedistribution.com/developers/faq/general-questions/can-i-publish-an-iframe-game-that-is-hosted-externally

**Not verified:** current public subscriber totals (Reddit shows weekly visitors/contributions instead), Poki payout minimum, a CrazyGames fixed revenue percentage or QA SLA, GameDistribution numeric size caps and which payout threshold currently applies.

---

## Portal build pack (new)

- **Guest portal mode:** open the site with `?portal=1` (or `?guest=1`) to hide sign-in, Discord, GitHub, install and watch buttons. Play now, offline solo (including Leviathan Raid and Survival) and Expedition still work with no account; Expedition stages can include Core Heist, and ultimates, evolutions, mine events and props work too. Online rooms (including room-selectable Core Heist), the World Eater raid, drop-in, 3D spectate, Practice range, Flight School and sign-in are disabled in this mode.
- **Pack the build:** run `npm run pack:portal` (or `npm run pack:portal -- --skip-build` to reuse the current `dist/public`). It builds the app and writes `dist/portal/deep-descent-portal.zip` with `index.html` at the root, plus `dist/portal/ITCH_PAGE.md` with ready page text, controls and credits. The packed `index.html` sets the guest-mode flag automatically, so the host needs no query flag; the watch link is hidden and Play now goes to offline solo. The files in `dist/public` stay unchanged.
- **Limits checked by the script:** at most 1,000 files, 200 MB per file and 500 MB extracted, matching the itch.io HTML5 rules. The ZIP writer has no extra dependencies.
- **What still needs the owner:** creating the itch.io, CrazyGames, Poki and GameDistribution accounts, filling in the store pages and uploading the pack. The script does not publish anything. Use the main web build for Reddit, DescentBB and the desktop app; use the pack for itch.io first, then a portal-specific build only where the rules allow it.
