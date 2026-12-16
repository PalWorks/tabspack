# Tab care: unused tabs sleep on their own, and a window sorts itself in one click

Written 2026-12-16T16:57:38+00:00. Owner chose Option C on 2026-12-16: phase 1 now with no host permission, phase 2 (page-level protections) later as an opt-in. Source study: The Marvellous Suspender, Auto Tab Discard, The Great Suspender Reloaded, Tab Wrangler (an auto-closer with a restore list) and, added by the owner 2026-12-16, Super Tab Sorter (sorts the tabs of the current window), read from their shipped source. Ideas only: every one of them is GPL or carries no licence, so no code is copied.

**Status, 2026-12-16T19:02:11+00:00:** both parts are built and merged to main (part A PR #20, part B PR #21) and ship together in 1.4.0; the relay accepts the new counts and the site's privacy page is 1.12 (PR #22). Left: MANUAL-CHECKS rows 17 to 19 for a person, then the 1.4.0 store release. Phase 2 (T-736) stays blocked on an ADR.

Two parts, two releases (owner, 2026-12-16, gate uc2): **A. Auto sleep** (sections 1 to 9) ships first; **B. Sort this window** (section 10) ships as the next release straight after, without waiting for usage data. They share the popup's new "This window" area, the commands, the right-click menu and its one new permission.

## Implementation plan

### Part A. Auto sleep

### 1. Problem

TabsPack opens every restored tab asleep (ADR-024 to ADR-027), but a tab woken later stays loaded forever. People who keep 50 to 300 tabs open pay in memory, battery and fan noise for tabs they have not looked at in hours. What the browsers already do: Edge's sleeping tabs take a chosen timeout and a never-sleep site list; Chrome's Memory Saver has modes and an "always keep these sites active" list but no minutes; Firefox unloads only when memory is low and offers no timer [Unverified: settings as of 2026-12, to re-check before the listing copy is written]. So the gap is narrower than "the browser cannot do this". TabsPack's difference is three things: one behaviour on Chrome, Edge and Firefox; a line that says why the current tab is still awake; and continuity with what TabsPack already does, where restored and synced tabs open asleep and now fall back asleep when they go unused.

### 2. Goal and non goals

Goal: a tab not used for N minutes is put to sleep with the browser's own discard, safely, on Chrome, Edge and Firefox, with protections a person can see and change, and with no new install warning.

Non goals for phase 1:
- No page of our own standing in for a tab (no placeholder, no screenshot, no favicon store). The browser keeps the real address. ADR-023 already says TabsPack never writes its own address into a tab.
- No closing of idle tabs. Closing stale tabs stays with B-204, which saves to a file first. The one close in this plan is duplicates during a sort (10.2), the same act as the existing Duplicates dialog of the Sessions page (T-722), with Undo.
- No content script, no `scripting`, no host permission. Unsaved form input, paused video and the YouTube position are phase 2.
- No `idle` permission: a wake from system sleep is detected from the alarm's own lateness (section 4.3).

### 3. What a person gets

1. **Settings, new card "Sleep".** Switch "Put unused tabs to sleep", **off by default for every install** until phase 2's form and media protections exist (both CEO voices: a half-written form in an idle tab is lost on discard, and a default that loses typing breaks "no silent data loss"); the card carries a "New" tag once, and its effect sentence says "A sleeping tab reloads when you return to it; anything typed and not saved is lost." LIMITATIONS gains that row. An "after" choice: 15, 30 minutes, 1 hour (default), 2, 4 hours, a day, custom (1 minute to 7 days; values outside are clamped and the field says so). Below, under "More": "Keep at least N tabs awake in each window" (default 0, off; its effect sentence says it applies to automatic sleep only, since the person's own Sleep actions ignore it), "Sleep a tab group when I collapse it" (asks for the groups permission when turned on), "Never sleep pinned tabs" (default on), "Never sleep these sites" (one site or pattern per line, same rules as the export exclude list). Every control has a one-line effect sentence.
2. **Popup, one line about the current tab**, under the account line. The popup stays a sync hub (ADR-062): sleep and sort add one status line and one "Sort tabs" button; Sleep other tabs, Keep this tab awake and Pause sit behind a "More" button on that line, not as more rows:
   - "Sleeps in about 25 min" (the idle time left, rounded up to the next check) with a "Sleep now" text button, or
   - "Stays awake: playing sound" / "pinned" / "on your never-sleep list" / "marked keep awake" / "this page can't sleep" (browser pages), each with a one-tap fix where one exists ("Allow sleep", "Remove from list"), or
   - "Auto sleep is off" with "Turn on".
   Under "More": "Sleep other tabs" (this window), "Keep this tab awake" as a toggle, and "Pause auto sleep for 1 hour" (Tab Wrangler's pause, shown as "Paused until 15:40" with "Resume").
3. **Keyboard commands**, no default keys (Chrome allows four suggested keys and three are taken): Sleep this tab, Sleep other tabs in this window, Sleep tabs to the right, Sleep all other windows, Keep this tab awake (toggle).
4. **Right-click menu**: on the page and on the toolbar button (Chrome and Edge); also on the tab strip on Firefox where the `tab` menu context exists. Items: Sleep this tab, Sleep other tabs, and two checkbox items as Tab Wrangler shows them, "Keep this tab awake" and "Never sleep <site>". Chrome has no `menus.onShown`, so the ticks are updated on `tabs.onActivated` and `windows.onFocusChanged`; Firefox also refreshes on `menus.onShown` where it exists. Detected by API probe, never by browser name.
5. **Badge** while a command runs, reusing the existing badge path (ADR-033). Sleep and sort share it: the latest action wins and clears the earlier one.
6. **Window types**: every bulk action and auto sleep act on `type: normal` windows only, never popup or app windows.
7. **Sessions page**: each window row of Open now (this browser only) gains "Sleep this window", which puts every eligible tab of that window to sleep at `bulk` strength (pinned, audible, never-sleep and the active tab stay awake), and its "K asleep" count updates to what actually slept (CEO E1).
8. **Usage counts** (only while the person's usage-counts switch is on, ADR-063): `sleep_used` with `via` in {popup, command, menu, sessions}, `sleep_auto` once a day with a bucketed count of tabs auto sleep put to sleep (existing BUCKETS; its date and running count kept in `storage.local` so a restart neither repeats nor loses it), `sleep_toggled` with `on` in {yes, no} so the day-7, day-30 and 24-hour turn-off measures of 7a can be computed and `sort_used` with `via` in {popup, command, menu}, and `settings_changed` keys `sleep_enabled`, `sleep_after`, `sleep_keep_awake`, `sleep_groups`, `sleep_pinned`, `sleep_sites`, `sort_mode`, `sort_inside`, `sort_pinned`, `sort_groups_by_name`, `sort_dupes`. The `menu` value ships only if the menu ships (taste T5). No URL, host or tab count beyond the existing buckets. The client allow list (`src/core/analytics.ts`), the relay's (`server/support-worker/worker.js`), PRIVACY.md and the site privacy page change in the same commit (CEO E2).

### 4. How it works

#### 4.1 Pure core, `src/core/sleep.ts`

- `whyAwake(tab, ctx, strength): Reason | null`. Three strengths. `auto` checks everything. `bulk` (the person asked for many tabs: Sleep other tabs, tabs to the right, other windows, Sleep this window) skips only the timer and the keep-N floor, so pinned and never-sleep tabs stay awake as their settings promise. `single` (the person named one tab: Sleep this tab, Sleep now) also skips pinned, the never-sleep list, the keep-awake mark, audible and `browserKeep`, exactly as the table below, because the person pointed at that tab; the popup labels the button "Sleep anyway" when the line shows a protection; neither strength ever sleeps a browser page, a tab with no committed address (ADR-025), or an already asleep tab. Requests from outside the person's own action are always `auto`.
- `whyAwake` takes `{ ignoreActive }` for the popup, which always looks at the tab being viewed: there `active` is skipped and "Sleeps in about N min" means the timeout counted from when the person leaves the tab ("Sleeps N min after you leave it").
- Reasons, in this order, so the popup names the first that applies: `special` (not http, https or file), `unsettled` (no committed url), `asleep`, `active`, `pinned`, `audible`, `keepAwake` (our per-tab mark), `browserKeep` (`autoDiscardable === false`, set by the person in the browser or another extension), `neverSite`, `recent` (idle less than N minutes), `floor` (keep-N).
- `pickSleepers(tabs, ctx, now)`: candidates are tabs with `whyAwake === null`; idle time is `now - max(tab.lastAccessed, leftAt[tab], ctx.resumedAt)`, where `leftAt` is when the person last left the tab (Chrome documents `lastAccessed` as when a tab last became active [Unverified on each engine], so without `leftAt` a tab read for two hours would sleep at the first check after the person leaves it). `leftAt` and the active tab per window live in `storage.session`, updated on `onTabActivated` and `onWindowFocusChanged`, deleted on `onTabRemoved`, migrated on `onTabReplaced`, and capped at the number of open tabs; in keep-N mode only the surplus beyond N awake tabs **per window**, oldest first. Protected tabs (pinned, audible, keep awake, never-sleep site) count as awake but are never chosen, as Tab Wrangler counts only unlocked tabs. The surplus is counted from the real number of awake tabs, not the candidate list (the Auto Tab Discard issue 464 lesson).
- `resumedAt` is the one clock rule for every "this time should not count" case: browser start, a wake from system sleep (4.3), the end of a pause, auto sleep turned on, and the timeout changed. It delays the first sleep by N minutes after any of those; it does not by itself spread the sleeps out. A **per-check cap of 20 tabs**, oldest first, does that: a window of 200 old tabs is put to sleep over successive checks, never in one burst (with a 5-minute check and 20 per check, about 50 minutes to clear 200 tabs that are already past their timeout; the popup says so while it happens: "Putting 180 tabs to sleep, 20 every few minutes"; the matrix and MANUAL-CHECKS expect that pace), and no per-tab state has to survive a browser restart.
- Reasons by strength (Y = this reason keeps the tab awake at that strength):

| Reason | auto | bulk | single |
|---|---|---|---|
| special, unsettled, asleep | Y | Y | Y |
| active | Y | Y | Y (checked after the switch of 4.5) |
| pinned, neverSite, keepAwake | Y | Y | no |
| audible, browserKeep | Y | Y | no (the person pointed at it; `browserKeep` is cleared by "Allow sleep") |
| recent, floor | Y | no | no |
- The never-sleep list never uses `siteOf` (part B's sort heuristic); a unit test keeps the two apart, so a wrong guess in sorting can never become a protection failure.
- Site rules: `compileSiteList` in `sleep.ts`. A line with no scheme, `/` or `*` is a host rule, tested on the lowercased hostname as `host === h || host.endsWith("." + h)`. Any other line is a URL glob with the export list's escaping and caps (200 lines, 200 characters) and at most 8 `*` per line, so matching cannot backtrack badly when it runs against every tab every check. `#` lines are comments. The export exclude list's anchored full-URL regex is not reused as is, because a bare `example.com` would never match `https://example.com/x` (`filters.ts:87`).
- Unknown `lastAccessed` is not a value (DOMAIN rule 7): a tab without it is treated as used at the first check that sees it, recorded in `storage.session`, never as idle since 1970.

#### 4.1a Adapter additions (hard rule 1)

`RawTab` gains `audible`, `autoDiscardable`, `discarded` (already read) and `lastAccessed` (already in types). `Capabilities` gains `discard` (`tabs.discard` present), `sessionStorage` (`storage.session` present) and `setAutoDiscardable`. Without `discard` or `sessionStorage` the Sleep card says "Not available in this browser version" and the switch is disabled, instead of a feature that looks on and never acts. `src/core/adapter/` gains, each probed in `capabilities.ts`: `getTab(id)`, `activateTab(id)`, `setAutoDiscardable(id, value)` (probed on Firefox), `groupTabs` extended to accept an existing `groupId`, `queryGroups(windowId)` and `moveGroup(groupId, index)` (with `tabGroups` only), events `onTabActivated`, `onTabReplaced`, `onWindowFocusChanged`, `onGroupUpdated` (only with `tabGroups`), `ungroupTabs`, and a menu facade `menus.create/update/removeAll/onClicked` over `contextMenus` or `menus` (menus are removed and recreated in `onInstalled` and `onStartup`, ignoring duplicate-id errors; titles also refresh on `tabs.onUpdated` when the active tab's address changes; on Firefox, `menus.onShown` refreshes ticks for the tab the menu was opened on, which may not be the active one), with `menuContexts` reporting whether a `tab` context exists. The fake adapter gains the same, plus Chromium-style id replacement on discard and `lastAccessed`.

#### 4.2 Background, `src/background/sleep.ts`

- One alarm, `sleep-check`, not a running timer loop (Tab Wrangler's 5-second loop needs a watchdog that reloads the extension; an alarm needs none), period `clamp(timeout / 6, 1, 5)` minutes, created or cleared from settings in `onSettingsChanged`, and ensured on every worker start (`onInstalled`, `onStartup` and the first event after a wake), like durability's alarms (ADR-048). The worker holds no state; what it needs between wakes is in `storage.session` (`resumedAt`, `lastCheckAt`, keep-awake tab ids).
- On each check: read tabs once, `pickSleepers`, then for each sleeper **re-read that one tab** and re-run `whyAwake` before discarding; abort that tab if it became active, changed address, started playing sound or lost its committed url. Then `adapter.discardTabs`, at most 5 at a time with a yield between batches.
- "Keep this tab awake" is stored as the tab's own `autoDiscardable = false` where the engine lets an extension set it (Chromium; Firefox per gate P6): it lives with the tab, survives an extension update, and also stops the browser's own discard. Only where it cannot be set is the mark kept in `storage.session`, which an update or restart clears; LIMITATIONS says so. Consequently `keepAwake` and `browserKeep` read the same flag on those engines and the popup shows one reason, "marked keep awake".
- Chromium replaces the tab id on discard (ADR-025): `storage.session` marks and `leftAt` are migrated using the `{from, to}` answer and `tabs.onReplaced`.
- A tab woken by the person gets a fresh idle clock for free, because `lastAccessed` moves.

#### 4.3 Waking from system sleep, without the `idle` permission

A missing `lastCheckAt` means `storage.session` was wiped, which is a browser restart: set `resumedAt = now` (this is how "browser start" is detected; `runtime.onStartup` is not relied on, ADR-048). If `now - lastCheckAt > max(2 * period, 10 minutes)`, the machine was asleep or the browser was closed (the 10-minute floor keeps late alarms under a browser's power saving from resetting the clock forever). Record `resumedAt = now`; idle time never counts the gap, so nothing sleeps until N minutes after the person is back. This replaces Auto Tab Discard's jittered re-arm with a rule that needs no permission and no randomness.

#### 4.4 Collapsed groups (optional `tabGroups`, already declared)

When the setting is on and the permission granted, `tabGroups.onUpdated` with `collapsed: true` schedules that group's tabs for sleep after 1 minute (a one-shot alarm armed to the earliest deadline; timestamps in `storage.session`); expanding cancels. Every tab still passes `whyAwake` at `auto` strength except the timer. If the permission is taken back, the setting turns itself off and Settings says why.

#### 4.5 Sleep this tab

The browser will not discard the active tab. "Sleep this tab" switches to the most recently used other tab in the window that is awake and not a browser page, else the neighbour to the right, then to the left, and wakes an asleep tab only as a last resort; then it discards. If the window has only this tab, it says so and does nothing.

### 5. Permissions and docs

- New required permission: `contextMenus` (Chrome, Edge) / `menus` (Firefox). [Unverified] no install warning on either; to be measured as `alarms` was. Needs an ADR and PLAN.md Table P8 row (AGENTS.md hard rule 4). Taste: drop the right-click menu and ship with no new permission at all.
- No other new permission. `tabs.lastAccessed` [Unverified] present on current Chrome, Edge and Firefox; probed in `capabilities.ts`; without it, the worker keeps its own last-active time per tab from `tabs.onActivated` in `storage.session`.
- PLAN.md: section 7 scope gains "automatic tab sleep, native discard only"; new FR-519 to FR-523.
- ROADMAP Table R1: T-733 (core and background), T-734 (popup line, commands, menu), T-735 (Settings card), T-736 (phase 2, page protections; blocked on its own ADR, below).
- DECISIONS: ADR-068 (auto sleep with native discard only, no placeholder; strength levels; system-sleep rule), ADR-069 (`contextMenus`).
- SECURITY.md: the new surfaces (discard on a person's action or a timer, the menu, the closing of duplicates) and why none is reachable by a web page or another extension.
- ARCHITECTURE section 7 (worker), DOMAIN ("asleep" already defined; add "keep awake", "never sleep"), LIMITATIONS (active tab cannot be discarded; Chrome tab-strip menu does not exist; headless Chromium crashes on discard, so the smoke run cannot cover it), CHANGELOG, README, store listing, site pages, PRIVACY (reads when each tab was last used, locally; nothing leaves the device), `_locales/en/messages.json`.

Other devices: `discarded` is carried in the sync record but not part of the change signature (`compare.ts`), so a tab that falls asleep does not trigger an upload; another device sees the asleep count as of the last real tab change. Kept deliberately (no upload churn from sleep); LIMITATIONS gains the row. A sort, by contrast, changes tab order, which is in the signature (`compare.ts:29`), so each sort and each Undo causes a recovery-copy write and a sync upload; accepted and recorded in LIMITATIONS.

### 6. Considered from the study and left out

| Idea | Source | Why not now |
|---|---|---|
| Own placeholder page, screenshots, favicon store | The Marvellous Suspender, The Great Suspender Reloaded | Tabs lost on uninstall; health checks and recovery machinery; ADR-023 |
| Close long-idle tabs into a restore list | Tab Wrangler, Auto Tab Discard trash | Closing is B-204's job, with a file written first and Undo |
| Rules engine (first match wins, conditions, outcomes) | Tab Wrangler | Three fixed protections and a site list cover the cases; a rules editor is a second product |
| Keep-awake marks surviving a browser restart by `index::url` keys | Tab Wrangler | Sites list persists; per-tab marks are deliberately "for now" |
| Active hours | Tab Wrangler | No one has asked |
| 💤 title mark, dimmed favicon | Auto Tab Discard | Needs a page script; phase 2 at the earliest |

### 7. Phase 2 (T-736, not built now)

Unsaved form input, paused video and the YouTube position need a script inside pages, which needs `scripting` plus an optional host permission for all sites. AGENTS.md hard rule 4 forbids any host permission beyond the relay and sync origins, so phase 2 needs an ADR that supersedes that rule by name before any work. Asked at the point of use, never at install.

### 7a. Success measure

Set before building from the existing usage counts (enablement at day 7 and day 30, turn-off within 24 hours, Sleep now use); the thresholds are kept in the owner's private notes, not in this public repository.

### 8. Tests

- Unit (`test/unit/sleep.test.ts`): every reason and its order; strengths; keep-N surplus with pinned, audible and asleep tabs mixed in; system-sleep gap; pause; turning on and shortening the timeout not mass-sleeping; missing `lastAccessed`; site rules (host, subdomain, wildcard, comment lines, caps); recheck abort cases; id replacement migrating marks.
- Adapter fake gains `discard` replacing ids like Chromium, and `lastAccessed`.
- Browser: `npm run matrix` and `matrix:firefox` on installed Chrome, Edge, Firefox with a 1-minute custom timeout: a background tab sleeps, the active, pinned, audible and keep-awake tabs do not, a collapsed group sleeps, the popup line reads right. Smoke covers the Settings card and popup line rendering at 360 px and wide, but not discard (headless crash, LIMITATIONS L3).
- MANUAL-CHECKS row: laptop lid closed for 30 minutes, nothing sleeps for N minutes after opening it.

### 8a. Gates before building

Five premises are unverified (P2 is settled) and each gates its task: P5 `tabs.group` with an existing `groupId` works without `tabGroups` (gates regrouping in T-737), P6 `autoDiscardable` settable on Firefox (gates "Allow sleep" there; else the fix link is hidden on that engine). P1 `lastAccessed` on all three engines (gates T-733; fallback in section 5 if absent), P3 no install warning for `contextMenus`/`menus` (gates the menu in T-734; if a warning appears, the menu is dropped, taste T5), P4 a moved asleep tab stays asleep (gates T-737). Firefox `tabGroups` collapse events and regrouping are probed in `capabilities.ts`; where absent, collapsed-group sleep and group-aware sorting are off on that engine, the matrix skips those checks there, and LIMITATIONS gains a row.

**Gate results, measured 2026-12-16 on headless Chrome 158, Edge 158 and Firefox 161 (recorded 2026-12-16T17:58:59+00:00).** All five gates are confirmed on all three engines.

| Gate | Result on Chrome 158, Edge 158 and Firefox 161 |
|---|---|
| P1 `lastAccessed` | Present on all three. It is the time the tab last became active, not when it was left, so TabsPack keeps its own "left at" time (section 4.1) |
| P3 no install warning for `contextMenus` or `menus` | None on Chrome 158 and Edge 158 (`chrome.management.getPermissionWarningsByManifest` gave the same warnings with and without it). None on Firefox 161 (it has no permission prompt string for menus). The menu stays: ADR-069 |
| P4 a moved asleep tab stays asleep | Confirmed on all three |
| P5 `tabs.group` into an existing group | Works without the `tabGroups` permission on all three |
| P6 `autoDiscardable` settable | `tabs.update` with `autoDiscardable` works on all three, so "Keep this tab awake" is stored on the tab itself on all three, and "Allow sleep" is offered on Firefox too |

Also measured the same day: Chromium changes the tab id on discard and Firefox keeps it (section 4.2 already handles the replacement).

### 9. Done when

`npm run verify` passes; matrix green on Chrome, Edge, Firefox; docs in section 5 updated in the same change; the popup line and Settings card checked at 360 px and desktop; "Sleep this window" on the Sessions page renders at 360 px and desktop and leaves every eligible tab asleep (E1); the analytics allow-list tests cover the new events and keys (E2); no new install warning measured on Chrome, Edge and Firefox.

### Part B. Sort this window

### 10. Sort this window

#### 10.1 Problem

TabsPack sorts tabs only inside an export file (`sortTabs` in `filters.ts`, for the file's order). The tabs a person actually looks at stay in the order they were opened, so twenty tabs of one site sit scattered across a window. Super Tab Sorter shows the demand and the trap: its author lost his rating to a version that sorted every window when one was asked, and it has no Undo.

#### 10.2 What a person gets

- Popup, "This window" area: **Sort tabs** (one button) with the mode remembered, and **Undo** in the confirmation line for 30 seconds ("Sorted 42 tabs. Undo").
- Modes, chosen in Settings card "Sorting" and in a small menu beside the button:
  1. **By site** (default): grouped by site, so `mail.google.com` and `drive.google.com` sit together under `google.com`, then by subdomain, path and query.
  2. **By title.**
  3. **Keep my site order**: Super Tab Sorter's best idea. Sites are ordered by where each first appears in the window, left to right, so a person sets the order by dragging one tab of each site, then sorting. Tabs inside a site keep their relative order (setting "Also sort inside each site", default off, applies to this mode only; "By site" and "By title" always sort fully).
- **Not moved unless asked**: pinned tabs stay where they are unless "Sort pinned tabs too" is on (default off), and then sort only among themselves. Other windows are never touched. There is no "sort all windows" in this plan (deferred, T-741): the failure Super Tab Sorter's author was punished for was an unasked sort of every window.
- **Tab groups**: a group's tabs are sorted inside the group and the group stays where it is. Sorting inside groups needs no permission (`tab.groupId` is readable without it). Reading group titles and moving whole groups needs the optional `tabGroups`, asked for only in the click that turns on "Order groups by name", before any other await, because a permission request outside the gesture is refused (as `groups-callout.ts` does today). Without it, groups keep their place and their tabs are sorted inside. Setting "Order groups by name" (default off) moves groups, ungrouped tabs after them, by title; a numeric prefix ("1. Work") sorts first, as Super Tab Sorter advises.
- **Duplicates**: "Close duplicates while sorting" (default off). Uses `dedupeKey` from `filters.ts`, and a tab whose address carries a user name or password is never closed, since `dedupeKey` leaves that part out: the rest of the address is compared, path, query and fragment included; only the scheme and host are lowercased before comparing, so two pages that differ anywhere else are never treated as duplicates, matches across the whole window (all segments), keeps the left-most after sorting, never closes an active, pinned or audible tab (if one of those is a duplicate it is kept and another copy closed instead, or none), closes the rest within this window only, and the Undo line covers them ("Sorted 42 tabs, closed 3 duplicates. Undo"). Undo reopens them asleep, in place, through the restore engine; a reopened tab has its address back but not its history, scroll or form state, and the Settings help line says so.
- Asleep tabs stay asleep: moving a tab does not load it. [Unverified] on all three engines; the matrix checks it. A suspender's wrapper sorts under the page it stands for, through `unsuspend.ts` (ADR-023), never under the suspender.

#### 10.3 How it works

- Pure core `src/core/sort-window.ts`: `planSort(tabs, groups, options) -> Move[]`, returning the target order per segment (pinned, each group, ungrouped). The site key is `siteOf(url)`, built on the existing `domainOf` (`filters.ts`) so there is still one host helper: the last two labels, or three when the second-last is a common second-level label (`co`, `com`, `org`, `net`, `ac`, `gov`, `edu` with a two-letter country code), so `bbc.co.uk` and `abc.net.au` group correctly with no public suffix list and no new dependency; a short built-in list of shared hosting suffixes (`github.io`, `gitlab.io`, `netlify.app`, `vercel.app`, `pages.dev`, `web.app`, `firebaseapp.com`, `blogspot.com`, `herokuapp.com`) counts one more label, so two people's `github.io` sites are two sites. [Inference] covers the large majority of real hosts; a wrong guess only affects grouping order, never loses a tab.
- Stable: equal keys keep their current order, so sorting twice changes nothing and Undo is exact.
- Apply where it was asked: `applySort(adapter, windowId)` is one shared function run by the popup's click handler or by the worker for a command or menu item; there is no new message protocol (the worker still answers none, ARCHITECTURE section 7). A sort is a few move calls and finishes in well under a second [estimated]; if the popup closes mid-apply, the read-back result is reported on the next popup open. A per-window lock in `storage.session` (30-second expiry) makes a second concurrent sort answer "Sort already running" instead of reading a half-moved window.
- Moves: one `adapter.moveTabs` call per segment; if it rejects (a tab closed meanwhile), fall back to per-tab moves, skipping missing ids. Then read the tabs back and repair group membership with `groupTabs` into the existing group and `ungroupTabs`, as Super Tab Sorter found it must. Then report tabs whose final position differs from the plan; nothing is silent (hard rule 7). A sort is not transactional: on failure it reports what moved and offers Undo for that.
- Undo: before moving, store the window's tab ids in order with their group ids, and for each closed duplicate its address, title, index, group, pinned state and container (`cookieStoreId`), in `storage.session` under the window id, for 30 seconds. Undo puts the surviving ids back in their stored relative order inside each segment through the same apply path (not by stored index, which is wrong once tabs were opened or closed), skips and reports ids that have gone ("2 tabs had closed"), and reopens closed duplicates asleep in their window, place, group and container. Tab id replacement (discard) is handled through `tabs.onReplaced` like the sleep marks.
- Commands (no default keys): Sort this window, Undo last sort (acts on the last sorted window, while its Undo record lives). Right-click: Sort this window.
- `siteOf` rules beyond the two-label rule: an IP address, `localhost` or a single-label host is its own site; `file:` tabs share one site key `file:` and sort by path; browser pages and other non-web schemes keep their current relative order and go after the web tabs of their segment.
- Where a result is reported: the confirmation line in the popup if it is still open, else the badge (count, success or failure colour) and the toolbar tooltip, and the next popup open shows "Last sort: 42 tabs, 1 could not be moved" with Undo while the Undo record lives (30 seconds), then the line alone for 5 minutes. Stored in `storage.session`.

#### 10.3a Done when

Unit tests for `planSort` and `siteOf` pass; the matrix sorts a mixed window (a group, pinned tabs, asleep tabs, a duplicate) on Chrome, Edge and Firefox with nothing woken, nothing out of its group, the duplicate closed and Undo restoring order, groups and the closed tab; the popup's Sort and Undo checked at 360 px and desktop.

#### 10.4 Docs and tasks

- PLAN.md FR-524 to FR-526; ROADMAP T-737 (core and apply), T-738 (popup, Settings, commands, menu). Shares ADR-069 (`contextMenus`). ADR-070: live sort, current window only, Undo, stable, own site rule instead of a suffix list.
- Unit tests: each mode, stability (sort twice equals once), groups kept and ordered by name, pinned untouched, numeric prefixes, `siteOf` table (`co.uk`, `com.au`, `github.io` counted as its own site [Inference: acceptable]), duplicates kept left-most, Undo plan exact. Matrix: sort a mixed window with a group and asleep tabs on Chrome, Edge and Firefox; nothing wakes, nothing leaves its group, Undo restores.

#### 10.5 Left out from Super Tab Sorter

| Idea | Why not |
|---|---|
| Typing a suspender's extension id | `unsuspend.ts` recognises suspender wrappers by shape (ADR-023), no id needed |
| "Group suspended tabs together" | Built for wrapper pages; native sleep keeps the real address, so there is nothing to separate |
| Welcome `alert()` that swallows the first click | A first click must do what it says |
| Public suffix list (`psl.min.js`) | A dependency (hard rule 6) and 100 KB; `siteOf` covers the common cases |

## Review record

Reviewed 2026-12-16 by /autoplan: CEO (Claude and Codex), DX (not applicable, no developer-facing surface), Eng (Claude and Codex), three spec-review passes. Owner gate 2026-12-16: uc1 keep close duplicates while sorting; uc2 auto sleep first, sort as the next release without waiting for data; menu, keep-N, group order, collapsed-group sleep and Sleep this window kept. Decisions: ADR-068 to ADR-070. Tasks: ROADMAP Table R1, T-733 to T-743. The full review record is kept outside the repository.
