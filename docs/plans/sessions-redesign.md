# Implementation plan: one Sessions page, devices and profiles, send between devices, support attachments

Written 2026-12-14T19:51:09+00:00. Approved design: version 4 of the clickable preview the owner signed off on 2026-12-14 (four rounds, v1 to v4), kept beside this file as [sessions-redesign-preview-v4.html](sessions-redesign-preview-v4.html). Open it in a browser; its layout, wording and behaviour are the target, its sample data and simulated actions are not. Owner decisions taken with it: drag to copy with Shift to move (Table D1 option A), computer and profile names asked once on each browser profile after it can read the account (Table M2 option A), required email and attachments with a privacy policy update in the same change (Table R3 option A).

Tasks: T-722, T-723, T-724, T-725, T-726 in [ROADMAP.md](../ROADMAP.md) Table R1. Decisions: ADR-056 to ADR-061 in [DECISIONS.md](../DECISIONS.md). This file is the build brief. When the build and this file disagree, the ADRs win and this file is corrected.

## 1. What changes for a person

| Before | After |
|---|---|
| Seven panes: Export, Import, Snapshots, Devices, Settings, Support, About | Four: **Sessions**, Settings, Support, About |
| Export needed a settings card and a preview tree | Tick tabs anywhere, press Export; the file type and the rest sit behind "More options" in a small panel |
| Import had a pane and a preview | The Import icon adds a file to Saved. Nothing opens until Open is pressed |
| Devices pane listed other browsers flat | Open now groups every browser profile under its computer, windows under each, and tabs under each window, with opened time, site icon, address and how long open |
| A tab could only be opened here from another device | Copy or move tabs between any windows on any device, by Copy to… or by dragging (Shift moves) |
| Theme as three labelled choices | One icon that cycles System, Light, Dark |
| Restore speed, recover suspended tabs, recovery copy and automatic snapshots were switches | All always on. Automatic saving offers 5, 15, 30 minutes (default), an hour, a day, a week or a custom interval |
| Support: chips for a topic, optional email, no attachments | Subject box, required email, up to 3 screenshots or a recording, checked on both ends |

## 2. Principles the build must keep

1. Tabs always open asleep (ADR-024 to ADR-027). Nothing in this change creates a loaded tab except the one active tab per window a browser insists on.
2. No silent loss (AGENTS.md hard rule 7). A move removes the source only after the copy is confirmed (ADR-060). Every delete, move and combine has Undo where it can be undone, and says plainly where it cannot.
3. No new permission and no new host. Local moves use `tabs.move`, which needs nothing beyond `tabs`. Commands use the sync origin, attachments use the relay origin.
4. Unknown is not a value (DOMAIN business rule 7). A tab with no opened time shows nothing in that column, with "Opened time unknown" for assistive technology, never a guess.
5. Mobile first at 360 px, 40 px targets, labels on key actions, tooltips on icon buttons, every drag has a click path.

## 3. Work, in lanes

Lanes 1, 2 and 3 run in parallel on their own worktrees from the prep commit. Lane 4 starts when 2 and 3 have merged, because it consumes their interfaces. Integration, audit and the outward documents (PRIVACY, SECURITY, README, store listing, site, CHANGELOG) are done once, after lane 4.

### Lane 1. The Sessions page (T-722)

Owns `src/ui/manager/` except the Settings, Support and About sections, `src/ui/shared/` theme pieces, `_locales/en/messages.json` for these strings, `docs/DESIGN.md`, `scripts/smoke.mjs`.

1. **Shell.** Wordmark at the top of the rail. Rail: Sessions, Settings, Support, About. Old hashes (`#export`, `#import`, `#snapshots`, `#devices`) land on Sessions; the popup's links follow. The theme control becomes one icon button that cycles System, Light, Dark, with its name as tooltip and accessible name, placed at the end of every page's title row. The System icon is a half filled circle, not a monitor (a monitor means a computer on this page).
2. **Title row.** "Sessions", then Duplicates (with a count badge, hidden at zero), Combine, a divider, Import (icon), Export (icon), theme.
3. **Open now.** Heading with the total and a sync status ("Synced just now", or "Sync is off"). Then one heading per computer (computer icon, name, operating system, number of browser profiles, tabs), then one row per browser profile (browser initial badge, browser name, profile name, "This browser" on this one, windows and tabs, synced time), then window rows, then tab rows. This browser's row starts open; everything else starts closed. A computer with one browser profile still shows the browser profile row, so every window sits at the same depth and every table lines up.
   - Window row: tri-state checkbox, "Window N", "<profile> profile" tag, "This window" on the focused one, "N tabs · K asleep · oldest opened X ago", up to 3 site icons (hidden once the window is open), hover actions in a fixed width slot: Save and Export here; Open here and Save on another device. Always visible on touch.
   - Tab row: checkbox, opened time as `06-Dec, 14:30` (24 hour, no day name; phones `06-Dec 14:30`), site icon (the existing local `_favicon` path on Chromium, then initials of the title's first two words, then the host's first letter), title, a moon when asleep (discarded, or a suspender page that `unsuspend.ts` recognises), the full address cut with an ellipsis and shown whole on hover, how long open (`12m`, `3h 10m`, `8d`, `2w`). The first 8 tabs, then "Show all N tabs".
   - Other devices come from the sync cache the Devices pane already reads (decrypted records and labels). Group by the label's `computer`, falling back to `name`; profile falls back to "Default" (lane 2 adds the fields).
   - Signed out: Open now shows this browser only and one quiet line, "See tabs from your other computers here", with "Turn on sync", which goes to Settings.
4. **Recent** (ADR-049's recent sessions) and **Saved** (snapshots, automatic ones tagged), each separated by a thin line. Row: chevron, name, "N windows · N tabs · when · device", 3 site icons, hover Open and More. More on Recent: Save, Export, Delete. More on Saved: Rename (inline, Enter saves, Escape cancels), Export, Delete. Delete has Undo. Storage note only above 80 percent of the quota. Empty state for Saved says what to do.
5. **Choosing tabs.** Every tab on every device has a checkbox. Click toggles, Shift-click chooses a range in screen order. While any tab is chosen a dark bar sits at the bottom: "N tabs chosen", clear, Copy to…, Export, Save. On phones Copy to and Export become icons and the list opens as a bottom sheet.
6. **Copy to… and dragging.** Copy to lists every window of every browser profile, grouped by computer, plus "new window" for each, and a "Move instead" checkbox. Tab rows are draggable; window rows and open window lists are drop targets. Default copies; holding Shift while dropping moves. A pill by the pointer says "Copy 3 tabs here · hold Shift to move". Both paths call lane 2's `transferTabs`. Undo when the result offers it; otherwise the toast says other devices update when they next sync.
7. **Open.** Opens the session or window directly, asleep, in new windows, through the existing restore engine with its report (ADR-057). Undo closes what was opened. Anything the restore reports (unopenable, skipped) appears as "N could not open" with Details, through the existing report view.
8. **Export panel.** From the Export icon, a window's Export, a session's Export, or the bar. Title says what is exported ("Export 3 chosen tabs", "Export all 32 open tabs", "Export Window 2, 12 tabs"). File type, then "More options" (chevron): include page titles, site icons, private windows; leave out duplicate tabs, pinned tabs, browser pages, tabs unused for a month; order and reverse; exclude patterns. These are the existing export settings, kept, moved.
9. **Import.** The icon opens a file picker, the file goes through `loadPack` and lands in Saved as a snapshot (the existing add-a-file path), with its report and Undo.
10. **Duplicates.** One dialog: duplicate tabs open in this browser (keep the first, close the rest), duplicates inside each saved session, and saved sessions that repeat their neighbour (the existing tidy candidates). All ticked; untick to keep. "Remove N duplicates", with Undo (closed tabs reopen asleep; snapshots restored).
11. **Combine.** Toggles pick mode on Saved; a bar asks for two or more; Combine uses the existing core `combine`, with Undo.
12. **Moved here as they are:** the recovery offer (ADR-049), the groups permission callout and the rating ask (T-711) mount at the top of Sessions.
13. **Phones.** Rail becomes a row of buttons, title row icons only with the badge on the corner, nested rows indent less, the profile tag on window rows hides (the browser profile row already says it), tab rows drop the address column.
14. **Arrival highlight and one feedback bar** (owner, 2026-12-14T19:56:19+00:00). After tabs land in a window on this page, the window opens if collapsed, scrolls into view only if off screen, and the new rows hold an accent tint that fades over about 1.6 s (no animation under reduced motion); a move fades the source rows out. Tabs sent to another device show at once as muted placeholder rows with "On its way", and a moved source keeps a "Moving" pill, until that device confirms. Every Sessions action reports in the bottom slot the selection bar uses: green for success with Undo where offered, red for errors and partial failures with Details or Retry (stays until dismissed, `role="alert"`), grey for neutral and pending; icon plus words, never colour alone; success and neutral dismiss themselves, paused on hover or focus.
15. **Retire** the Export, Import, Snapshots and Devices panes and any module left with no caller. Keep the restore engine, `loadPack`, the exporters, compare, snapshots and durability: they move under the new page, they do not change.

### Lane 2. Devices, profiles and sending between devices (T-723, T-724)

Owns `src/core/sync/`, `src/core/transfer.ts` (new), `src/background/sync.ts`, the adapter's new `moveTabs`, `server/sync-worker/`, `docs/SYNC.md`, `scripts/e2e-sync.mjs`.

1. **Names in the label (ADR-059).** The encrypted label gains `computer` and `profile`. `name` stays and equals `computer`, so a 1.3 reader still shows something sensible. Old labels read as computer = `name`, profile = "Default". New exports: `setDeviceNames(adapter, { computer, profile })` stores them in `syncState` and re-uploads the label; `knownComputers()` lists the distinct computer names from the cache so a new browser profile can pick one. The first device asks right after it makes the key, a joining device right after its approval opens the key (only then can it read the other labels). Defaults: computer = "<OS> computer" (for example "Linux computer"), profile = "Default".
2. **Inbox on the server (ADR-060).** Migration `0003_inbox.sql`:
   ```sql
   CREATE TABLE commands (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, target_device_id TEXT NOT NULL,
     sender_device_id TEXT NOT NULL, key_id TEXT NOT NULL, blob TEXT NOT NULL, size INTEGER NOT NULL,
     created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', done_at INTEGER);
   CREATE INDEX commands_target ON commands (account_id, target_device_id, status);
   CREATE INDEX commands_sender ON commands (account_id, sender_device_id);
   ```
   Routes (all token authenticated):
   - `POST /v1/devices/:id/inbox` `{commandId, keyId, blob}`. `commandId` is 22 characters of base64url chosen by the sender. 201 `{ok:true}`. 400 `bad_request`; 404 `not_found` (target not in the account); 409 `key_mismatch`; 409 `duplicate`; 413 `too_large` (blob over `MAX_COMMAND_BYTES`, default 262144); 429 `inbox_full` (target has `INBOX_MAX_PENDING`, default 200, pending).
   - `GET /v1/inbox` 200 `{commands:[{commandId, senderDeviceId, keyId, blob, createdAt}]}`: the caller's pending commands, oldest first, at most 50.
   - `POST /v1/inbox/:commandId/done` 200 `{ok:true}`; only the target may; 404 otherwise.
   - `GET /v1/outbox?ids=<comma separated, at most 50>` 200 `{commands:[{commandId, status}]}` for the caller's own sent commands; unknown ids are omitted.
   - Expiry: pending commands live 14 days (`COMMAND_TTL_DAYS`), done ones 7 days. The daily cron deletes both. Removing a device, sign out and Reset delete its commands, sent and received.
3. **Command envelope.** The existing envelope with kind `command`; additional data `tabspack-sync/v1|command|<accountId>|<targetDeviceId>|<keyId>|<commandId>`. Plaintext JSON, gzip when larger than 1 KB:
   - `{"v":1,"op":"open","window":{"w":2,"firstUrl":"…","count":12} | "new","tabs":[{"url","title","pinned"}]}`
   - `{"v":1,"op":"close","tabs":[{"w":0,"t":5,"url":"…"}]}`
4. **Applying on the target.** Polled on a new periodic alarm `tabspack-sync-inbox` every 5 minutes while signed in with a key, and whenever a TabsPack page opens. `open`: the window is found by position in this device's current capture, accepted only when its first address and tab count still match, else by a window whose first address matches, else a new window; tabs are created asleep through the restore engine's tab creation path, with URL scheme filtering, and refused addresses reported in the toast the next time a page opens. `close`: a tab is closed only if the address at that window and position still matches, or the same address appears once in that window; anything not found is left alone and counted. Then `done`, then an upload, so the sender sees the change.
5. **`transferTabs(adapter, picks, destination, move)`** in `src/core/transfer.ts`. `picks` are `{deviceId, w, t, url, title, pinned, tabId?}` (tabId only for this browser); destination `{deviceId, w: number | "new"}`.
   - This browser to this browser: copy creates asleep tabs; move uses `adapter.moveTabs`, which keeps the tab's state. Undo offered.
   - Another device to this browser: copy creates here; move creates here, then sends `close` to the source.
   - This browser to another device: sends `open`. Move records a pending move in `syncMoves` and closes the local tabs only after `GET /v1/outbox` says the `open` is done.
   - Another device to another device: sends `open`; move records a pending move and sends `close` to the source after the `open` is done.
   - Returns `{done, pending, failed:[{url, reason}], undo?}`. Pending moves are checked on every inbox poll and dropped after 14 days with a note in `syncState.lastError`.
6. **Adapter:** `moveTabs(tabIds, {windowId, index})`, returning the moved tabs, wrapped like every other call.
7. **Tests:** worker unit tests for every route, error and cap; engine tests with the fake browser for each of the four transfer cases, the window matching rules and the close safety check; `scripts/e2e-sync.mjs` extended to copy and move between two browsers through a local worker.

### Lane 3. Support attachments and always-on settings (T-725, T-726 core)

Owns `src/core/relay.ts`, `src/core/support.ts`, `src/core/attachments.ts` (new), `src/core/settings.ts`, `src/core/durability.ts`, `src/background/durability.ts`, `server/support-worker/`.

1. **`src/core/attachments.ts`.** `sniff(head: Uint8Array)` returns `image/png`, `image/jpeg`, `image/webp`, `image/gif`, `video/mp4`, `video/webm` or null, by magic bytes only. `checkAttachments(files: {name, size, head}[])` returns per file ok or a reason code (`type`, `too_large`, `too_many`, `total_too_large`). Limits: 3 files; images 10 MB each; videos 20 MB each; 25 MB together (base64 of 25 MB stays under the 40 MB a Resend message allows [Unverified: Resend's limit as documented, not measured]). SVG and everything else refused.
2. **Relay payload.** Adds `subject` (1 to 120 characters) and `attachments: [{mime, data}]` (base64). The reply address is required by the extension (Table R3). `isSendable` requires a subject, at least 10 characters of message and a valid email. Timeout grows with the payload. The mail client fallback carries no attachments, and returns a flag so the page can say so.
3. **Worker.** Accepts the old payload (1.3 clients: no subject, email optional) and the new one. Rejects bodies over 36 MB by `Content-Length` before reading. For each attachment: decode, sniff again, refuse a mismatch or an oversize, strip metadata (JPEG: drop APP1 to APP15 except APP2 and APP14, and COM; PNG: drop `tEXt`, `zTXt`, `iTXt`, `eXIf`, `tIME`; WebP, GIF and video unchanged, which LIMITATIONS records), name it `attachment-N.<ext>` from the sniffed type, never from the sender, and attach it to the Resend message. Nothing is written to storage. Subject: control characters and line breaks removed, 200 characters at most, prefixed `[TabsPack]`. Rate limits unchanged.
4. **Always-on settings (ADR-058).** `recoveryCopy`, `recoverSuspended` and `unloadRestored` read as true whatever is stored. Restore batch and delay read as the Balanced values. `autoSnapshotHours` becomes `autoSnapshotMinutes`: stored 0 becomes 30, any other stored hours become hours times 60; allowed 1 to 10080; default 30. The durability alarm uses it. `autoSnapshotKeep` stays (1 to 50, default 10).
5. **Tests:** sniffing and limits, payload shape, the worker's validation and stripping with fixture bytes, the settings migration, the alarm period.

### Lane 4. Settings, Support and About pages (T-724 UI, T-725 UI, T-726 UI)

Starts after lanes 2 and 3 merge. Owns those three sections of the manager, the popup's sync section, and their strings.

1. **Settings.** Sync: one switch (on starts sign in inline: email, code, then the join or key flow already built), then the device list grouped by computer, each computer with a pencil (rename the computer for every browser profile on it), each browser profile beneath with its profile name and a bin (remove, with Undo where the server allows; this browser has no bin). Saving: "Save sessions automatically" with the interval menu and, for Custom, a number and unit on the same line; "Keep the last N automatic saves"; Keyboard shortcut with Change. Reset settings with Undo. Nothing about restore speed, suspenders or opening asleep.
2. **Naming card (M2 option A).** After the key is made or the approval opens it, on whichever page is open (popup or manager): "Which computer is this?" (the known computers, or a new name prefilled "<OS> computer") and "Name this profile" (prefilled "Default"). One button saves, and closing it keeps the defaults.
3. **Support.** Left: Subject (placeholder "Something is broken / Idea / Question"), Message with counter, Email (required, inline errors), attachments by button or drop with thumbnails and remove, checked with `checkAttachments` before sending, "Include version and browser details", Send with "Sending…". Right: "Enjoying TabsPack?" with 4.5 decorative gold stars and a button, both linking to the Chrome Web Store review page. When the relay falls back to the mail client, say attachments were not included.
4. **About.** Version with What's new, Privacy.
5. **Popup.** Theme stays a cycling button. Sync section shows computer and profile names, the naming card, and links into the new Sessions page instead of the retired panes.

## 4. Integration and release

1. Merge lanes 1, 2, 3 into `feat/sessions-redesign`; run `npm run verify`, `npm run smoke`, `node scripts/e2e-sync.mjs`. Then lane 4, and the same again.
2. Strict audit by a reviewer that did not write the code, against this file, the ADRs, AGENTS.md and the preview: correctness, data loss paths, security of the two workers, accessibility at 360 px and desktop in both themes. Fix, rerun.
3. Outward documents in one commit: PRIVACY.md 1.8 and its site page (required email, attachments not stored, command envelopes, computer and profile names inside the encrypted label), SECURITY.md (attachment validation, inbox caps), README, `store_listing.md`, the site pages, CHANGELOG, MANUAL-CHECKS rows for drag, cross-device move and attachments, LIMITATIONS rows (window matching on another device, metadata not stripped from WebP, GIF and video).
4. Pull request with what ran and what did not. After it merges: `npm run sync:deploy` (applies migration 0003) and `npm run relay:deploy`, then live checks on both workers. Store submission stays a separate decision.
