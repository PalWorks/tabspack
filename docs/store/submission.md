# Submission answers

What each store asks at upload time, with the answer already decided. Task T-505.

## Table T1: Permission justifications

Word for word from [PLAN.md](../../PLAN.md) Table P8. A reviewer who asks about a
permission gets this, not an improvisation.

| Permission | Required | Justification |
|---|---|---|
| `tabs` | Yes | Read the address and title of the tabs you have open, which is the whole function of the extension: exporting them. It is never used to read page content, and no content script is injected anywhere |
| `storage` | Yes | Keep your settings and the snapshots you save, in this browser profile only |
| `downloads` | Yes | Write the export file you asked for, with a sensible name, without a save dialog every time |
| `alarms` | Yes, since 1.1.0 | Wake the background worker for the recovery copy and automatic snapshots, every 5 minutes for sync while signed in, and, only if auto sleep is on, every 1 to 5 minutes to check for unused tabs. No install warning: ADR-048 |
| `contextMenus` on Chrome and Edge, `menus` on Firefox | Yes, since 1.4.0 | The right-click items Sleep this tab, Sleep other tabs, Keep this tab awake, Never sleep this site and Sort this window. An item acts only when clicked, on the tab clicked, and reads nothing by itself. Measured 2026-12-16: no install or update warning on Chrome 158, Edge 158 or Firefox 161. ADR-069 |
| `tabGroups` | Optional, requested from a button in the interface | Restore a tab group's title, colour and collapsed state. Refusing it still restores the tabs, and the extension says so |
| `favicon` | Yes on Chrome and Edge, not declared on Firefox | Show the small site icon next to each tab in the list of another of your own devices. It reads the icons your browser already stores on this machine, through the extension's own address, and never asks any website for an icon. Letters are shown where there is no stored icon, and always on Firefox |
| Host permissions | **None required** | The extension never reads or changes the content of a page. At install it holds no host access at all. Anonymous usage counts reach the relay's `/v1/events` without one, because the relay answers CORS for any origin (ADR-063) |
| `https://tabspack-support.palworks.ai/*` | Optional, requested from the Send button in the Support pane | The address that receives a support message the user has written and read. It is requested at the moment of use rather than at install, and declining it is handled: the same message goes to the user's own mail client instead |
| `https://tabspack-sync.palworks.ai/*` | Optional, since 1.3.0, requested from the Sign in button for sync | The sync server. It sends the user a sign-in code by email and stores each device's copy of its open tabs, encrypted in the extension with a key the server never sees (the user approves each new device on one that already syncs), so the user can open them on their other devices. Sync is optional and off until sign-in; declining leaves everything else working. ADR-051 |

**If a reviewer asks about usage counts.** While the switch in Settings is on
(on by default in Chrome and Edge; off by default in Firefox, which asks for
the `technicalAndInteraction` consent first), the extension batches events from
a fixed list, with tab counts only as ranges, a random installation number,
version, browser family and language, and posts them to
`https://tabspack-support.palworks.ai/v1/events`. The relay checks every field
against the same list, drops the IP address and forwards to PostHog and Google
Analytics. No SDK of either is in the package. ADR-063.

**If a reviewer asks about the support form.** The user writes a message and
sees it in full. Send posts exactly four fields to `https://tabspack-support.palworks.ai/v1/support`
(subject, body, an optional reply address, and an always-empty honeypot field)
and that message is forwarded to one fixed inbox. No identifier, no cookie, no
account, no analytics and nothing about the user's tabs is in the payload, which
two unit tests assert. The browser's own optional-permission prompt gates the
request, so no user can be connected to anything without agreeing first.

**If a reviewer asks how the no-network claim is enforced.** `scripts/lint.mjs`
fails the build on `fetch`, `XMLHttpRequest`, `EventSource`, `WebSocket` or
`importScripts` anywhere in `src/`, with two exceptions, each pinned to its own
origin: `fetch` in `src/core/relay.ts`, which sends a support message and the
anonymous usage counts (ADR-063) to the relay, and `fetch` in
`src/core/sync/transport.ts`, which talks to the sync server (ADR-051). Every other transport is banned even there. No remote script,
font, stylesheet or image exists anywhere in the package, and the content
security policy pins `script-src` to `'self'`.

## Table T2: Privacy answers

| Question | Answer |
|---|---|
| Does it collect personally identifiable information? | Yes, only if the user types a reply email address into the optional field in the Support pane and presses Send. It is used to answer that message and for nothing else. Nothing is collected otherwise |
| Health information? | No |
| Financial or payment information? | No |
| Authentication information? | No. A pack never contains cookies, tokens, headers or form values, by design and by specification |
| Personal communications? | Only what a user chooses to write in the Support pane and press Send on, which is a message addressed to us. It is used to answer them and nothing else, it is not stored by the relay that carries it, and it is never combined with anything else |
| Location? | No |
| Web history? | The extension reads the tabs you have open **only when you ask it to export**, and writes them to a file on your own machine. No tab, address, title or count is ever transmitted anywhere |
| User activity? | Yes, since ADR-063: anonymous counts of which TabsPack features are used, with a random installation number and tab counts as ranges, never addresses, titles or anything typed. The current answer is Table S8 in `store_listing.md` |
| Website content? | No. No content script, no page access |
| Is data sold or transferred to third parties? | Never sold, never transferred for anyone else's purposes. A support message the user sends is carried by Cloudflare Workers and delivered by Resend, acting only to get it to our inbox |
| Is data used for anything other than the single purpose? | No |
| Is data used to determine creditworthiness or for lending? | No |
| Remote code | None. Everything runs from the package, and the content security policy pins scripts to the package itself |

## Chrome Web Store

- Single purpose: the paragraph in `store_listing.md` Table S8, pasted exactly.
- Upload the contents of `dist/chrome`, zipped, not the folder itself.
- Assets: the 128 px store icon, five 1280 by 800 screenshots, the 440 by 280
  small promo tile and the 1400 by 560 marquee. All in `assets/store/`, made by
  `npm run store-art`. The upload order and what each shows are in
  `store_listing.md` Table S10. They were recaptured from 1.1.0 on 2026-09-28,
  so screenshot 5 shows the snapshot tools: upload them with 1.1.0, not before.

## Edge Add-ons

- The same package as Chrome.
- Assets: the 300 by 300 logo, at least one 1280 by 800 screenshot.
- Note in the submission that the extension requests no host permission at
  install, sends anonymous usage counts to its own relay while the switch in
  Settings is on (ADR-063), and otherwise makes no network request unless the
  user presses Send in the Support pane or signs in to optional sync, each
  gated by the browser's own permission prompt.

## Firefox, AMO

- `npm run pack` writes every archive to `dist/artifacts/`, including the `.xpi` and the source zip. Upload those rather than zipping a folder by hand.
- AMO requires the source when the submitted code is generated by a build step,
  which this is: submit the repository archive with `README.md`, `package.json`
  and the build instruction `npm ci && npm run build`, and name node 20 or later.
- The extension id is in `manifest.firefox.json` under `browser_specific_settings`.
- **The source archive rebuilds byte identical.** Checked 2026-09-28 for 1.1.0: `tabspack-1.1.0-source.zip` unpacked into an empty directory, `npm ci && npm run build`, and `diff -r` against `dist/firefox` and `dist/chrome` found no difference. The archive is made from committed files, so pack only after committing: an uncommitted file is missing from it, which is how the first attempt failed.
- `npm run lint:amo` runs AMO's own linter over `dist/firefox`. It must report **zero errors**. It reports about fifty warnings and two notices, all of them the same thing: `strict_min_version` is 115 while `tabs.group`, `tabGroups.query`, `tabGroups.update` and `permissions.request` arrived in Firefox 139. That is deliberate. Every one of those calls sits behind a capability probe, so on Firefox 115 to 138 the extension installs and works with everything except tab group titles and colours, which it says it cannot do. Raising the minimum to 139 to silence the warnings would lock out those versions for a feature they were never going to have. Since 1.1.0 four more warnings say the same about `data_collection_permissions`, which Firefox 140 introduced and older versions ignore. AMO's own validation of the 1.1.0 upload on 2026-09-28 agreed: 0 errors, 40 warnings, 2 notices, every one of them this. For 1.4.0 (run 2026-12-16T19:01:54+00:00) it reports 0 errors, 69 warnings and 2 notices, of the same kinds: the APIs new in 1.4.0 are `tabs.ungroup` and `tabGroups.onUpdated`, which sort and collapsed-group sleep reach only behind the same probes; the rest are the minimum version warnings above and `permissions.request` on Firefox for Android. One real consequence was found in reading them, and fixed before the AMO upload: Firefox 115 to 139 reject the `data_collection` key in `permissions.request`, which would have made the Support pane's Send fall back to mail there. The request now retries without the key, in the same click. Chrome 1.1.0 was packed before that fix; the fix is a Firefox only branch, so the Chrome package behaves identically.
- **Data collection, 1.1.0.** AMO requires new extensions to declare what they collect, in `browser_specific_settings.gecko.data_collection_permissions` ([Mozilla's guide](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/), read 2026-09-28). TabsPack requires nothing, `"required": ["none"]`. It lists as optional what a support message can carry:
  - `personalCommunications`, the message itself
  - `personallyIdentifyingInfo`, a reply address, only if one is typed
  - `technicalAndInteraction`, the browser name and version, only if the box is ticked

  Firefox asks for them in the same prompt as the relay's address, at the moment Send is pressed. Local storage is not collection under Mozilla's definition, so snapshots, automatic snapshots and the recovery copy need no declaration. ADR-048

  **Since 1.3.0** the optional list adds `browsingActivity`, for sync: the encrypted copy of the open tabs is browsing activity under Mozilla's categories, even though the server cannot read it. It is asked for, together with `personallyIdentifyingInfo` for the sign-in email, in the same prompt as the sync host, when Sign in is pressed, and retried without the key on Firefox 115 to 139. ADR-051

## Installing a build in Firefox before it is signed

The route that looks obvious does not work, and the error does not say why.
`about:addons` → gear → **Install Add-on From File** refuses anything Mozilla
has not signed, with **"This add-on could not be installed because it appears to
be corrupt"**. The file is fine. Release Firefox simply will not run an unsigned
extension, and it does not say so: ADR-034.

Two routes work.

| Route | How | Lasts |
|---|---|---|
| **Temporary add-on**, the normal one for testing | `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → pick `dist/firefox/manifest.json` | Until Firefox closes |
| **Developer Edition or Nightly** | `about:config` → set `xpinstall.signatures.required` to `false`, then install `dist/artifacts/tabspack-<version>-firefox.xpi` from `about:addons` | Permanently, in that build only |

Release Firefox will install the `.xpi` permanently only once AMO has signed it.
AMO signs unlisted submissions too, so a signed private build can be had before
the listing is public.

## Before any submission

1. The milestone exit test in [ROADMAP.md](../ROADMAP.md) passes.
2. The cross browser matrix in [TESTING.md](../TESTING.md) Table X2 is green, by hand.
3. `npm run verify` and `npm run smoke` are green.
4. The version in `package.json` and both manifests match, and CHANGELOG.md has
   a heading for it.

## The 1.3.0 release, updated 2026-12-15T19:35:42+00:00

1.3.0 (sync, copy and move, the Sessions redesign, usage counts, the uninstall page, the T mark and the audit fixes of T-732) passed `npm run verify`, `npm run smoke` and `scripts/e2e-sync.mjs` on 2026-12-15T19:35:42+00:00. `npm run pack` wrote the four archives after its key scan found nothing. The Chrome listing was published at 1.1.0 when 1.3.0 was prepared. The Chrome dashboard answers for 1.3.0 are in store_listing.md Tables S6, S8, S10 and S14; they change the `storage` and `alarms` justifications, add `favicon` and the two optional hosts, drop `sessions`, and tick User activity and Personal communications.

**Chrome 1.3.0 was submitted for review on 2026-12-15T19:51:28+00:00**, from the dashboard in the maintainer's browser, with "publish automatically after review" left on. Done in that session: the package uploaded (draft 1.3.0, permissions tabs, storage, downloads, alarms, favicon and the optional tabGroups); the description replaced with the block in store_listing.md; the five new screenshots in order, the small and marquee tiles and the T store icon uploaded in place of the old ones; the single purpose and the six justifications (tabs, storage, downloads, alarms, favicon, tabGroups) pasted from Tables S6 and S8; Personally identifiable information, Personal communications, Web history and User activity ticked, the other five not; the three certifications ticked; test instructions added (no account needed, how to try sync). The dashboard asks no justification for optional hosts and no remote code question for this item. The promo video field stays empty: the new video is not on YouTube yet (Table S15). Edge and AMO 1.3.0 were not submitted that day.

**Firefox 1.3.0 was submitted to AMO on 2026-12-16T08:42:17+00:00** (version id 6869175, Firefox only, listed), from the AMO Developer Hub in the maintainer's browser, after the Firefox audit of that day:

- AMO 1.1.0 had been live since 2026-10-01 at https://addons.mozilla.org/firefox/addon/tabspack/ (9 daily users when checked), but nothing in the repository knew: the rating ask was silent in Firefox, the Support page's review card sent Firefox users to the Chrome Web Store, and the site still said the listing would follow. Fixed in commit 6047332, which is what the Firefox package was built from. That commit changes nothing Chrome or Edge run differently.
- The AMO listing itself was out of date: its description said "no sync, no analytics" and that the source was MIT, its privacy policy was version 1.4. The description, privacy policy (1.11), screenshots, captions and icon were replaced, and the licence for 1.3.0 set to AGPL 3.0 only.
- `npm run lint:amo` and AMO's own validator: 0 errors, 60 warnings, all the Firefox 115 note above (new since 1.1.0: `commands.openShortcutSettings`, Firefox 137, also probed).
- The source archive rebuilt byte identical again: unpacked into an empty folder, `npm ci && npm run build`, and `diff -r` against `dist/firefox` and `dist/chrome` found nothing; the `.xpi` unpacks to exactly `dist/firefox`.
- `node scripts/firefox-load.mjs`: installs in Firefox 161. `node scripts/matrix-firefox.mjs --grant-groups`, headless: 25 of 25 rows.
- AMO asks for the source after the version notes in its current flow, not before. The release notes and notes to reviewer as submitted are in store_listing.md Table S17.

**1.3.0 is live on both stores (checked 2026-12-16T13:19:10+00:00).** The Chrome listing now carries the promo video (`NX38kZvCjc0`, Public), submitted as a listing-only update that is pending review. AMO had attached the MIT licence to 1.3.0; it was set to GNU AGPL v3.0 only from Manage Authors and Licence, and the public API now reports `AGPL-3.0-only`.

**Edge has never been submitted.** A search of Edge Add-ons for TabsPack on 2026-12-16T08:42:17+00:00 found nothing. `dist/artifacts/tabspack-1.3.0-edge.zip` is the package for the first submission, from Partner Center, Table S16. On 2026-12-16T12:32:36+00:00 the maintainer deferred the listing until the usage counts show Edge demand.

## Where the release stands, updated 2026-09-28

Everything that can be prepared without a person is prepared. What is left needs
an account, a fee or a decision, and none of those is something an agent may do
on somebody's behalf.

### Table T5: The pre-submission gate, checked

| Gate | State |
|---|---|
| Milestone exit test | M8 passed 2026-09-26, recorded in ROADMAP.md Table R13. For 1.1.0, M9's rows in Table R14 are done, and B-502 was published to npm on 2026-09-28 |
| Cross browser matrix | Chrome 27/27, Edge 27/27, Firefox 26 of 28 with 2 skipped, nothing failed, run 2026-09-26 for 1.0.0. For 1.1.0, re-run 2026-09-28 headed with the flags: **Chrome 30/30, Edge 30/30, Firefox 26 of 28 with 2 skipped, nothing failed**, the three new recovery rows included. Adding `alarms` adds no Chrome update warning, measured with Chromium's own warning API. The two skips and the four rows in Table R10 are in [MANUAL-CHECKS.md](../MANUAL-CHECKS.md) and are **not yet done** |
| `npm run verify` | Green for 1.1.0 on 2026-09-28, including 309 unit tests, 0 addons-linter errors and the npm package test |
| `npm run smoke` | Green, 129 checks, on 2026-09-28 |
| Version | `1.1.0` in `package.json` and both manifests, with a CHANGELOG heading. 1.0.0 is live on Chrome; 1.1.0 is pending review there |
| Packages | Built, in `dist/artifacts/`, and audited: manifest at the archive root, no source map, no `.env`, no 32 character account id, no credential shape anywhere in the source archive |

### Table T6: What is actually blocking each store

| Store | Credential | Blocking |
|---|---|---|
| **Chrome Web Store** | On this machine, and verified: an OAuth client, a publisher id, and a refresh token that exchanges for an access token carrying the `chromewebstore` scope. Checked 2026-09-26, read only | Nothing. 1.0.0, item `bgomldlmhkecjeceibdphdkoencnghjm`, was rejected once for keyword spam (other products named in the description), fixed, resubmitted 2026-09-26, and is **live**, confirmed through the API on 2026-09-28: [chromewebstore.google.com/detail/tabspack-cross-browser-ta/bgomldlmhkecjeceibdphdkoencnghjm](https://chromewebstore.google.com/detail/tabspack-cross-browser-ta/bgomldlmhkecjeceibdphdkoencnghjm). **1.1.0 was uploaded through the API on 2026-09-28** (`uploadState: SUCCESS`), the dashboard steps below were done by the maintainer, and it is **pending review**, confirmed through the API the same day |
| **Edge Add-ons** | The maintainer's existing Partner Center account, Edge program already enrolled. A second signup with a Gmail address failed on 2026-09-28 with error 715-123280 and is not needed | Nothing. 1.1.0 is being submitted by the maintainer, Table S16 |
| **AMO** | The `palworks` account on addons.mozilla.org, created 2026-09-28 | Nothing. 1.1.0 was **submitted 2026-09-28**, add-on URL `addons.mozilla.org/firefox/addon/tabspack/`, with the source archive, and waits for review (the public API answers 401 until it is listed). The source archive was rebuilt again that day and is byte identical to the `.xpi` |
| **npm**, for the `tabspack` package | Published 2026-09-28, [npmjs.com/package/tabspack](https://www.npmjs.com/package/tabspack). The `palworks` npm account, company owned, on this machine's npm CLI through `npmu palworks` | npm refuses a publish without two factor authentication. `npm publish --access public` from `packages/tabspack` prints a browser link to approve with two factor; `--otp` is not used. Fallback: a granular token with bypass two factor, seven day expiry, revoked after the publish |

### The 1.1.0 update, submitted 2026-09-28

Done, and pending review. Kept as the checklist for the next update. Uploading
does not submit it. Before pressing **Submit for review**, in this order:

1. **Privacy practices**: add the justification for `alarms`, and for the
   optional `sessions`, from `store_listing.md` Table S6. A new permission with
   no justification is a rejection waiting to happen.
2. **Privacy practices**: replace the "Web history" answer with the one in
   Table S8, which now says the recovery copy is on from install.
3. **Store listing**: paste the description box from `store_listing.md` again
   (it gained the crash and recent sessions paragraph), and replace
   screenshots 1, 4 and 5 with the files in `assets/store/`.
4. **Submit for review.** Existing users keep 1.0.0 until it is approved, and
   adding `alarms` shows them no warning (TESTING.md, measured 2026-09-28).

The upload call, for the next version: the same as below, but a `PUT` to
`/upload/chromewebstore/v1.1/items/bgomldlmhkecjeceibdphdkoencnghjm`.

### The first Chrome upload, as it was done for 1.0.0

A new item, so it is a `POST` to the items endpoint rather than a `PUT` to one.
Nothing here publishes: the upload creates a draft, and publishing is a second,
separate call or a button in the dashboard.

```
ACCESS=$(curl -s https://oauth2.googleapis.com/token \
  -d client_id=... -d client_secret=... \
  -d refresh_token=... -d grant_type=refresh_token | jq -r .access_token)

curl -s -X POST -H "Authorization: Bearer $ACCESS" \
  -H "x-goog-api-version: 2" \
  -T dist/artifacts/tabspack-1.0.0-chrome.zip \
  "https://www.googleapis.com/upload/chromewebstore/v1.1/items"
```

The credentials are in `~/.secrets` and are read at the moment of use. None of
them is in this repository and none of them should ever be.

The listing text to paste into the dashboard is [`store_listing.md`](../../store_listing.md),
which carries the name, the summary, the description, a justification for every
permission, the privacy answers and the artwork list, in the order the dashboard
asks for them.

### After a store accepts it

Table S11 of `store_listing.md` has the three things, and the one that changes
behaviour is this: the listing URL goes into `LISTINGS` in `src/core/rating.ts`
and into `NETWORK_ALLOWLIST` in `scripts/lint.mjs`. Until then `anyListingKnown()`
is false and no rating ask is ever shown, which is correct: an ask with nowhere
to go is worse than no ask.
