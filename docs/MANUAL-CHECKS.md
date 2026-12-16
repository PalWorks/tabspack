# The four checks a machine cannot do

| Field | Value |
|---|---|
| Version | 1.1 |
| Date | 2026-09-28 (updated 2026-12-16T18:37:24+00:00: row 19, sorting a real messy window, T-737, T-738; updated 2026-12-16T17:58:59+00:00: rows 17 and 18, auto sleep and the right-click items, T-733, T-742; updated 2026-12-15T16:10:09+00:00: row 15 partly done live; updated 2026-12-15T15:57:36+00:00: row 15, the uninstall page, T-729; updated 2026-12-15T13:02:28+00:00: row 11 delivery confirmed, three fixes from the live check; updated 2026-12-15T12:31:38+00:00: results for rows 4, 7, 10 to 14 from a live check in Chrome against the deployed servers, Table M3; updated 2026-12-15T07:22:11+00:00: row 13, the popup as a sync hub and the two-line sign in, T-727; updated 2026-12-14T21:24:13+00:00: rows 10 and 11, the naming card and support attachments, lane 4 of the Sessions redesign) |
| Task | `T-507`, the last four rows of [TESTING.md](TESTING.md) Table X2 |
| Time needed | About thirty minutes |
| Needed before | `T-509`, the first store submission |

Everything else in the matrix is automated and green. These four are not
automated because they cannot be: a driver cannot answer a browser's own
prompt, a suspender has to be a real installed extension, a keystroke on a
virtual display does not always arrive, and nothing automated has an opinion
about how something looks.

This page exists so the sitting is twenty minutes with one document open, not
an afternoon with the roadmap, the testing doc and the source beside each other.

**Before you start.** `npm run build`, then load `dist/chrome` at
`chrome://extensions` with developer mode on, and `dist/firefox` at
`about:debugging#/runtime/this-firefox` with Load Temporary Add-on, pointing at
the `manifest.json` inside the folder.

Write the result of each check in the last column of Table M1 at the bottom and
commit it. A blank column is the honest state until then.

## 1. Grant the `tabGroups` permission at the prompt

**Why a person.** No driver can answer a browser's own permission dialogue.
`npm run matrix -- --grant-groups` grants it programmatically and exercises
everything behind it, which leaves exactly one thing untested: the dialogue.

**Chrome or Edge.**

1. Open three tabs, select two of them, right click and group them. Name the
   group `Reading`, and give it a colour that is not the default.
2. Open the TabsPack manager. The Export pane should show a callout offering
   the tab groups permission, because a group is in scope.
3. Press the button in the callout. **The browser's own prompt appears.**
   Accept it.
4. The callout goes away without a reload.
5. Export. Open the file. The group must carry `"title": "Reading"` and the
   colour you chose, not a bare membership number.

**What failure looks like.** The prompt does not appear at all, which means the
request was made outside the click that caused it. Or the callout stays after
accepting, which means nothing re-read the permission. Or the file has groups
with no `title`, which means the permission was granted but the collector did
not notice.

**Then do it the other way.** Remove the permission at `chrome://extensions`,
Details, Permissions. Export again. The file should carry bare group membership
and the report should say, in words, that groups came out with no names. A
silent loss here is the defect ADR-030 exists to prevent.

## 2. A recovered suspended tab, against the suspender that made it

**Why a person.** The suspender has to be installed, and its parked pages exist
only inside a real profile. A fixture proves the parser; only the real thing
proves the parser is parsing what the suspender actually writes.

1. Install **The Great Suspender Original**, **Auto Tab Discard** or **Tabby**
   from the store, whichever you already use.
2. Open five ordinary pages. Let the suspender park at least three of them: use
   its own "suspend this tab" menu item rather than waiting.
3. Export with TabsPack, `Recover suspended tabs` on, which is the default.
4. In the file, every suspended tab must carry **the real address of the page**,
   not the suspender's extension URL. The export report must say how many were
   recovered.
5. Restore the file into new windows. The real pages must open. No tab may land
   on a suspender page.

**What failure looks like.** An address beginning `chrome-extension://` in the
file. A recovered count of zero when three were parked. A restored tab showing
the suspender's holding page rather than the site.

**The version matters.** Note which suspender and which version in Table M1.
These extensions change their URL format between releases, and a row that does
not say what it tested tells nobody anything later.

## 3. A keyboard command in Firefox

**Why a person.** The key arrives and the command does not fire on a virtual
display. The same key fires the same command in Chrome and Edge, and rebinding
to `Ctrl+Shift+U` ruled out the `Alt` modifier, so the product is not what is in
doubt. It is the display.

1. In Firefox, with the add-on loaded, open several tabs.
2. Press **`Alt+Shift+E`**. A `.tabspack.json` file must be written to your
   downloads, and the toolbar badge must report the count.
3. Press **`Alt+Shift+S`**. A saved session must appear under Saved on the Sessions page.
4. Check the shortcuts the browser reports: the Keyboard shortcut row in Settings lists them, and they
   must match the keys that just worked.

**What failure looks like.** Nothing happens. If so, check
`about:addons`, Manage Extension Shortcuts, for a conflict with another add-on
before recording it as a failure: a clash is a conflict, not a defect.

## 4. Look at it

**Why a person.** Nothing automated has an opinion about how something looks.
The contrast is computed, the layout is measured at five widths and the strings
all come from `_locales`. None of that says whether it is any good.

Go through all four pages (Sessions, Settings, Support, About) in both themes, in a window that is not maximised, and again at 360 px wide (rewritten 2026-12-14T21:30:00+00:00 for T-722). Cycle the theme with the icon at the end of each page's title row and with the popup's theme button: every open page should follow.

- **Sessions.** Open now lists this browser's windows under Chrome (or Edge, or Firefox) and the profile name; expand a window: each tab shows its opened time as `06-Dec, 14:30`, a site icon or initials, its address cut with an ellipsis, and how long it has been open; a tab asleep shows a moon. Tick two tabs: the dark bar shows Copy to, Export and Save. Export the two and open the file: only those two are in it. Save them, then rename the new row under Saved, delete it and press Undo. Press **Duplicates** with a tab open twice, and **Combine** with two saved sessions. Open a saved session: its tabs open asleep in a new window, and Undo closes them. Every action reports once in the bottom bar, green, red or grey, and the new rows flash briefly where they land.
- **Moving between windows.** Drag a tab onto another window row: it is copied. Drag again holding **Shift**: it is moved, with the original gone and Undo bringing it back. Then do the same with the keyboard only, through Copy to and its Move instead box.
- **Settings.** Saving: change the interval, pick Custom with a number and unit on one line, and a value outside 1 minute to 7 days is refused inline. Nothing on the page offers to turn off the recovery copy, suspender recovery or opening asleep.
- **Support.** See row 11.
- **Automatic protection.** Open a dozen tabs, wait a minute, then quit the browser from a terminal with `pkill -9` on its process, and start it again. If the browser does not bring the tabs back, TabsPack should offer them: a badge on the toolbar, a line in the popup, and a card at the top of the Sessions page whose button reopens them asleep, with Undo. **Recent** should now list the session you had, with Open and, under More, Save, Export and Delete.
- **Settings** and **About.** Is anything stated twice? Do the restore speed
  presets read as plain choices, and does **Undo** after **Reset** put things
  back?
- **The popup**, which is the surface most people see most often. Since T-727 it is a sync hub: signed out, the hero and Turn on sync; signed in, the status line, Tabs from other devices, and a tab click that opens the page in this window asleep (its tab loads only when you click it). Compare it with [plans/sessions-redesign-preview-v5.html](plans/sessions-redesign-preview-v5.html).

Then the one thing worth doing deliberately: **make the window narrow**, about
a third of the screen, and look again, then as narrow as the browser allows:
the rail should be a row of chips, the scope a two by two grid, and Export or
Restore in a bar at the bottom. The automated check proves nothing
overflows. It has no view on whether the result is usable.

Note anything that looks wrong as a new row in the roadmap rather than fixing it
here. A note is cheap and a half fix during a test pass is not.

## Table M1: Results

Fill the last column in, one line each, and commit it. `not yet` is the honest
state of a check nobody has done.

| # | Check | Browser | Result |
|---|---|---|---|
| 1 | The `tabGroups` prompt is answered and the group keeps its name | Chrome | not yet |
| 1 | The same, and refusing it still exports with a stated loss | Edge | not yet |
| 2 | A real suspender's parked tab is recovered to its true address | Chrome or Edge | not yet |
| 3 | `Alt+Shift+E` and `Alt+Shift+S` fire | Firefox | not yet |
| 4 | Four pages, two themes, one narrow window, the Sessions actions, dragging with and without Shift, and Copy to by keyboard | Any | Chrome passed 2026-12-15 (live check, Table M3): all four pages in both themes at 1280 and 360 px with no sideways scroll, Copy to by mouse. Dragging and Copy to by keyboard not repeated here (smoke covers them) |
| 4 | A killed browser that did not restore its tabs is offered them on the Sessions page, and they reopen asleep | Chrome or Edge | not yet |
| 5 | Retired by ADR-051 with the T-718 test; kept as history. Devices pane, T-718: the popup line opens it; the first Send shows the relay host prompt; declining opens the mail app and shows the founding link; granting sends and shows it | Chrome and Firefox | not yet |
| 6 | Retired by ADR-051: the founding page has no Pay now button. After `npm run relay:deploy`: Pay now on the founding page lands on the thanks page, and `npm run relay:tally` shows one more `tabspack-demand/pay-click-site`. Click once from Firefox and once from Safari and note whether each lands in `pay-click-site` or `pay-click-site-u` | Chrome, Firefox, Safari | not yet |
| 7 | Sync, T-719, rewritten for the approve flow under T-720 on 2026-12-13T18:52:46+00:00. Against the deployed sync worker, with migration 0002 applied. Device A: Sign in shows the host prompt (Firefox: with `browsingActivity`); the emailed code arrives from the sync sender and signs in; with no passphrase asked, A makes the key and syncs. Device B, a second profile or browser, signs in to the same email with a new code: it shows a 2 digit number and "Waiting for approval", and A's popup or manager shows a banner with the same number, and a dot appears on A's toolbar button. Approve on A: within a few seconds B shows A's tabs, and A lists B once B has uploaded (change a tab, wait the 5 minute window, open the popup). Open here lands in the import preview; a private window's tabs never appear. Not me path: a third sign in (or B signing in again) shows the banner; Not me on A makes B say it was denied, with a button to ask again. Start fresh path: on B, under "No other device to hand?", press Start fresh; B syncs with a new key, and A, on its next open, says "Approve this browser again" and is approved from B. Sign out and remove device each do what they say | Firefox, and Chrome or Edge as the second device | Chrome passed 2026-12-15 (live check, Table M3): real emailed codes, A made the key, B's number matched A's popup banner and toolbar dot, Approve, Not me then Ask again, Start fresh then Approve this browser again, remove device with Undo, sign out with Undo. Firefox host prompt: not driven, owner's rough test only |
| 8 | The browser matrix rerun against the 1.3.0 build, headed with `--grant-groups --keys`, compared with the 1.1.0 totals in TESTING.md Table X2 | Chrome, Edge, Firefox | not yet |
| 9 | Tab details on another device, T-720, ADR-055, added 2026-12-13T19:16:19+00:00. With two signed in profiles syncing: on Chrome and Edge, the Sessions page and the popup's device list show a site icon beside each tab of the other device, and with the network panel or a blocker open, no request is made for any icon (the icons load from `chrome-extension://<id>/_favicon/`); a tab with no stored icon shows a letter. On Firefox every tab shows a letter, and the `favicon` permission is absent from `about:debugging`. Each tab shows host, and a line such as "Opened 10:42 · open 3 days · last used 2 hours ago", with the full times on hover. Open a tab, wait, and see its time read sensibly. Quit and restart the browser: tabs that were open before the restart keep their opened time (or say "at least"), and a tab opened after the restart is stamped exactly. [Unverified] Whether Chrome or Edge show any permission warning for `favicon` on update; look at the update prompt and record it | Chrome, Edge and Firefox | not yet |
| 10 | The naming card, T-724, ADR-059, added 2026-12-14T21:24:13+00:00. With the deployed sync worker: on a fresh profile, turn on sync from the Settings switch; right after the key is made, "Name this browser" shows at the top of the page with the computer as a name field prefilled "<OS> computer" and the profile "Default". Save a computer name. On a second profile of the same computer, once its approval opens the key, the card offers that computer as a choice; pick it and name the profile. Both browser profiles now sit under one computer on Settings and on Sessions, on both devices, after their next sync. Repeat on a third profile with the popup open instead of the manager: the card shows in the popup, Escape closes it, and it is not asked again. With a screen reader: the card's heading, the radio group and both fields are announced, and every control is reachable by Tab | Chrome or Edge, and Firefox | Chrome passed 2026-12-15 (live check, Table M3): prefilled Linux computer and Default, second profile offered the first's computer, both under one computer; in the popup the card shows, Escape closes it (fixed that day) and it is not asked again. Screen reader: not checked |
| 11 | Support attachments, T-725, ADR-061, added 2026-12-14T21:24:13+00:00. After `npm run relay:deploy`: on Support, Send on an empty form shows an error next to each field and asks for no permission. Attach a real screenshot by the button, a phone photo (a JPEG with a location) and a short recording by dragging them onto the drop zone: each shows with a thumbnail or a play mark and its size. An SVG renamed `.png` and a 30 MB video are refused next to the drop zone, and a fourth file is refused as one too many. Send: the browser asks for the relay host the first time; the email arrives with `attachment-1.png`, `attachment-2.jpg` and `attachment-3.mp4`, and the photo's location metadata is gone. Decline the host prompt on a second try: the mail app opens and the bar says the attachments were not included | Chrome and Firefox | Chrome passed 2026-12-15 (live check, Table M3): empty form errors, three files with thumbnails and sizes, fourth refused, SVG as .png refused, 33 MB video refused, Send accepted by the relay; the email arrived (read with Himalaya, 2026-12-15) with attachment-1.png, attachment-2.jpg and attachment-3.mp4, the reply-to set, and the photo's APP1 location segment gone (206,026 bytes, the original without it). Not seen: host prompt (granted in the test copy), Firefox |
| 12 | Copy and move between devices, T-723, ADR-060, added 2026-12-14T21:30:00+00:00. After `npm run sync:deploy` (migration 0003), with two signed in browsers A and B that both hold the key: on A, tick two of B's tabs and Copy to a window of A: they open asleep there, flash, and the bar is green. Move one of B's tabs to A with Move instead: within 5 minutes (or on opening a TabsPack page on B) it closes on B, and never before it exists on A. Move one of A's tabs to a window of B: A shows it as On its way on B and Moving on A; once B opens it, A's original closes. Close B's browser first and repeat: the original on A stays open and keeps its Moving label until B is back. Rename the computer on one browser profile of a computer with two: the other profile shows the new name after it next syncs | Chrome and Firefox | Chrome passed 2026-12-15 (live check, Table M3): Copy to of two tabs opened them asleep with a green bar, Move instead closed the tab on B only after it was on A, a move to B showed Moving and On its way and A's tab closed once B had it. Closed-browser and rename paths not repeated |
| 13 | The popup as a sync hub and the two-line sign in, T-727, ADR-062, added 2026-12-15T07:22:03+00:00. With two signed in browsers against the deployed sync worker: B's popup shows "Synced ... · N devices", A's row with its computer, browser mark, profile, tab count and last sent time, and A's first four tabs with their real site icons (Chrome and Edge) or initials (Firefox). Click one: it opens in B's current window without stealing the tab in front, asleep, and loads only when its tab is clicked. Click it again: "already open". Turn off the network: the line says Offline with a time. Sign in a third profile: A's popup shows the compact banner whose number matches the third profile's; Approve works from the popup. On Settings of a fresh profile: the email and Email me a code on one line; pressing it with a typo says so under the box; the real code from the mailbox, pasted or filled in by the browser's one-time-code suggestion, signs in on the sixth digit with nothing else pressed. Firefox: the host prompt still appears on Email me a code | Chrome or Edge, and Firefox | Chrome passed 2026-12-15 (live check, Table M3): status line, A's row, first four tabs, real icon for a site B had visited and initials for the rest, click opens asleep in this window behind the current tab, already open, Offline with a time, compact banner and Approve from the popup, one-line sign in, typo error, sixth digit signs in. Firefox: owner's rough test only |
| 14 | Anonymous usage counts, T-728, ADR-063, added 2026-12-15T07:48:23+00:00. After the secrets are set and `npm run relay:deploy`: (a) Chrome, fresh profile: Settings, Privacy shows Share anonymous usage counts on; within about 5 minutes of using the popup and Sessions, the PostHog project shows `popup_opened` and `manager_opened` with `$lib` `tabspack-relay`, no person profile and no IP, and GA4 Realtime shows the same events. (b) Turn the switch off: `chrome.storage.local` holds `analytics: { enabled: false }` and no `analyticsQueue`, and DevTools Network on the service worker shows no request to `/v1/events` for 10 minutes of use. (c) Firefox, fresh profile: the switch is off and nothing reaches `/v1/events`; turning it on shows Firefox's own prompt for technical and interaction data; Deny leaves it off with the sentence in the bar; Allow turns it on and events arrive; removing the consent in about:addons stops sending. (d) Site: first visit shows the card; DevTools shows no request to googletagmanager.com before Accept; Accept loads it and sets `_ga`; Cookie choice then Reject deletes `_ga` and reloads without it | Chrome, Firefox, site | (a), (b) and (d) passed 2026-12-15 (live check, Table M3): events reached PostHog with $lib tabspack-relay, no IP and no person profile, and GA4 Realtime; off cleared the queue and alarms and sent nothing; the site loaded no Google request before Accept, set _ga on Accept and removed it on Reject. (c) Firefox consent prompt: not driven, owner's rough test only |
| 15 | The uninstall page, T-729, ADR-064, added 2026-12-15T15:57:36+00:00. After `npm run relay:deploy` with `GCHAT_WEBHOOK_URL` set and the site deployed: (a) in a fresh Chrome profile, open the manager once, then remove TabsPack: the uninstall page opens with `v`, `b`, `l`, `d=0`, `a=1`, `s=off` and a `c`, and shows no cookie banner; (b) Send with nothing chosen shows the reason error, a bad email shows the email error, and nothing typed is lost; (c) pick a reason with a short comment and an email: Thank you shows, one message arrives in the Chat thread `tabspack-uninstall`, no email arrives, and `npx wrangler d1 execute palworks-feedback --remote --command "SELECT category, delivered FROM feedback WHERE product='tabspack' ORDER BY created_at DESC LIMIT 3"` shows the row with `delivered` chat; (d) a comment over 500 characters arrives as an email to support@ with the Reply-To and no Chat message; (e) PostHog shows `uninstall_page_opened` and `uninstall_reason` with the install's id and no words; (f) Firefox: the page opens on removal; (g) delete the test rows afterwards | Chrome, Firefox, site | Partly done 2026-12-15T16:10:09+00:00, against the deployed relay (version c6fb982d) and site: (b) both errors and kept text, checked headless at 360px and 1280px; (c) a short answer showed Thank you, reached the Chat thread (`delivered` chat) and sent no email; (d) a 717 character answer arrived in connectwithpalani as "[TabsPack] Uninstall feedback: Tabs did not come back as expected" with the Reply-To and no Chat message; (e) PostHog shows `uninstall_page_opened` and `uninstall_reason` under the install id; (g) the 4 test rows and 4 counter keys deleted. Left for the store release: (a) and (f), removal from a real install |
| 16 | The 1.3.0 audit, T-732, ADR-067, added 2026-12-15T19:35:42+00:00. (a) Firefox: restore a pack whose tabs carry a container id this profile does not have, and a private window with private access off: every tab opens asleep, and the restore says how many lost their container. (b) With two signed in browsers, press Start fresh on A: the account address gets the notice email, and B shows Ask to join without asking on its own until pressed. (c) Double-click Open, Save and Combine on the Sessions page: one action each | Firefox, Chrome | not yet |
| 17 | Auto sleep after a closed lid, T-733, ADR-068, added 2026-12-16T17:58:59+00:00. Turn on Put unused tabs to sleep in Settings with a short time such as 15 minutes, close the laptop lid for 30 minutes, open it: nothing sleeps for N minutes after opening (N is the chosen time), then the tabs you have not used start to sleep, at most 20 every few minutes, oldest first. The tab in front, a pinned tab and a tab playing sound stay awake | Chrome, Edge and Firefox | not yet |
| 18 | The right-click items on the Firefox tab strip, T-742, ADR-069, added 2026-12-16T17:58:59+00:00. Right-click a tab that is not in front: Sleep this tab, Sleep other tabs, Keep this tab awake and Never sleep this site act on the tab you clicked, not on the tab in front, and the two checkboxes show that tab's state. Chrome and Edge have no tab strip menu, so check the same items on the page and the toolbar button | Firefox, and Chrome or Edge for the page and button | not yet |
| 19 | Sort this window on a real messy window, T-737, T-738, ADR-070, added 2026-12-16T18:37:24+00:00. Open a window of about thirty of your own tabs from several sites, with a pinned tab, a tab group, a sleeping tab and two copies of one page. Press Sort tabs in the popup with By site: tabs of one site sit together, the pinned tab and the group stay where they were, the sleeping tab is still asleep, and the line says how many tabs were sorted. Press Undo within 30 seconds: the old order comes back. Sort again with Close duplicates while sorting on: the second copy closes, the tab in front stays, and Undo reopens it asleep. Sort a second window and check the first is untouched | Chrome, Edge and Firefox | not yet |

## Table M3: The live check of 2026-12-15

Added 2026-12-15T12:31:38+00:00. The owner did a rough hands-on pass in real
browsers and asked for the rest to be driven. These were run against the
deployed sync worker, relay and website, with real emailed codes read from the
mailbox, in headless Chromium profiles started for the check (never the owner's
own browser windows). The test copy of the build had the sync and relay hosts
granted in its manifest, because no driver can answer the browser's prompt.

| Area | Rows | Checks | Result |
|---|---|---|---|
| Sign in, approve, naming, popup hub | 7, 10, 13 | 22 | 22 passed after one fix to the check itself (a matcher took `about:blank` for the clicked tab) |
| Copy and move through the Sessions page | 12 | 9 | 9 passed |
| Not me, Ask again, Start fresh, remove, sign out, naming card in the popup | 7, 10 | 12 | 10 passed first time; Escape in the popup did not close the naming card, fixed the same day (`naming-card.ts`), then passed |
| Support attachments | 11 | 8 | 8 passed, including the delivered email with the photo's location removed |
| Usage counts in Chrome, and the site's consent | 14 | 10 | Passed; PostHog and GA4 Realtime both showed the events |
| Four pages and the popup, two themes, 1280 and 360 px | 4 | 16 | 16 passed for sideways scroll; screenshots looked at by eye |

Still for a person: every Firefox prompt (sync host, technical and interaction
data), Edge, a screen reader on the naming card, and dragging tabs with and
without Shift.

Three wording fixes followed from the check the same day (the popup lists only
tabs it can open, an unapproved browser says Waiting for approval, the footer
follows sync) and were checked live; the test devices were then removed from
the test accounts.

